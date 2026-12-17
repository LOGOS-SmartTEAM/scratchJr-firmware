"use strict";

/* ── ESP32 (Bots & Blocks): patch the base image and flash it over Web Serial ──
 *
 * Loaded before app.js. Nothing here touches the page: app.js passes the bytes to
 * patch and a progress callback. */

const ESP32_APP_OFFSET = 0x10000; /* the app's place in the merged base image, which goes at 0x0 */
const ESP32_FLASH_BAUD = 460800;

/* ── app image patching ───────────────────────────────────── */

/* Every part of an ESP32 app image is covered by a checksum and a SHA-256 at its end;
 * the bootloader refuses to start an app where either is wrong. Returns where they go
 * and what they must be for the current contents. */
async function esp32Seal(app) {
  const view = new DataView(app.buffer, app.byteOffset, app.byteLength);
  if (app[0] !== 0xe9 || app[23] !== 1) {
    throw new Error("The base firmware is not a valid ESP32 image.");
  }
  let offset = 24;
  let checksum = 0xef;
  for (let segment = 0; segment < app[1]; segment += 1) {
    const length = view.getUint32(offset + 4, true);
    offset += 8;
    for (const end = offset + length; offset < end; offset += 1) checksum ^= app[offset];
  }
  /* The checksum is the last byte of the 16-byte row that follows the segments. */
  const checksumAt = offset | 15;
  const hashAt = checksumAt + 1;
  if (hashAt + 32 !== app.length) {
    throw new Error("The base firmware has an unexpected length.");
  }
  return {
    checksumAt,
    checksum,
    hashAt,
    hash: async () => new Uint8Array(await crypto.subtle.digest("SHA-256", app.subarray(0, hashAt))),
  };
}

async function esp32SealIsValid(app) {
  const seal = await esp32Seal(app);
  const hash = await seal.hash();
  return app[seal.checksumAt] === seal.checksum && hash.every((value, i) => app[seal.hashAt + i] === value);
}

function findOnce(bytes, marker, what) {
  const found = [];
  for (let at = bytes.indexOf(marker[0]); at !== -1; at = bytes.indexOf(marker[0], at + 1)) {
    if (marker.every((value, i) => bytes[at + i] === value)) found.push(at);
  }
  if (found.length !== 1) {
    throw new Error(`Expected to find 1 ${what}, found: ${found.length}.`);
  }
  return found[0];
}

/* patches: [{ marker, bytes, what }]. Each marker is replaced by bytes of any length. */
async function patchEsp32Image(baseImage, patches) {
  const image = baseImage.slice();
  const app = image.subarray(ESP32_APP_OFFSET);
  if (!(await esp32SealIsValid(app))) {
    throw new Error("The base firmware is damaged.");
  }

  /* Locate every marker before writing: a name may contain another marker's text. */
  const places = patches.map(({ marker, what }) => findOnce(app, marker, what));
  patches.forEach(({ bytes }, i) => app.set(bytes, places[i]));

  const seal = await esp32Seal(app);
  app[seal.checksumAt] = seal.checksum;
  app.set(await seal.hash(), seal.hashAt);
  return image;
}

/* ── flashing ─────────────────────────────────────────────── */

/* The flashing stub on the chip reports MD5, which Web Crypto does not offer. */
function md5Hex(bytes) {
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, bytes.length << 3, true);
  view.setUint32(padded.length - 4, bytes.length >>> 29, true);

  const shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
  const sines = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];

  for (let block = 0; block < padded.length; block += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i += 1) {
      let mix, word;
      if (i < 16) { mix = (b & c) | (~b & d); word = i; }
      else if (i < 32) { mix = (d & b) | (~d & c); word = (5 * i + 1) % 16; }
      else if (i < 48) { mix = b ^ c ^ d; word = (3 * i + 5) % 16; }
      else { mix = c ^ (b | ~d); word = (7 * i) % 16; }
      const sum = (a + mix + sines[i] + view.getUint32(block + word * 4, true)) | 0;
      const shift = shifts[i >> 4][i % 4];
      [a, d, c, b] = [d, c, b, (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0];
    }
    [a, b, c, d].forEach((value, i) => { state[i] = (state[i] + value) | 0; });
  }

  const digest = new DataView(new ArrayBuffer(16));
  state.forEach((value, i) => digest.setInt32(i * 4, value, true));
  return Array.from(new Uint8Array(digest.buffer), (value) => value.toString(16).padStart(2, "0")).join("");
}

/* code: "noPort" | "portBusy" | "noConnection" | "wrongChip" | "writeFailed".
 * app.js turns it into a message; detail is extra text for that message. */
class Esp32Error extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

const canFlashEsp32 = () => "serial" in navigator;

/* Must be called directly from a click: the browser only opens its port list then. */
async function chooseEsp32Port() {
  try {
    return await navigator.serial.requestPort();
  } catch (error) {
    throw new Esp32Error("noPort");
  }
}

/* onProgress(stage, fraction): stage "connecting" | "writing" | "verifying". */
async function flashEsp32(port, image, onProgress) {
  onProgress("connecting", 0);
  const { ESPLoader, Transport } = await import("./lib/esptool-js/bundle.js");

  /* Open and close once so that "another program has the port" is not mistaken for
   * "the board does not answer". */
  try {
    await port.open({ baudRate: 115200 });
    await port.close();
  } catch (error) {
    throw new Esp32Error("portBusy");
  }

  const transport = new Transport(port);
  const log = (text) => console.debug("[esptool]", text);
  const loader = new ESPLoader({
    transport,
    baudrate: ESP32_FLASH_BAUD,
    terminal: { clean() {}, write: log, writeLine: log },
  });

  try {
    try {
      await loader.main();
    } catch (error) {
      console.error(error);
      throw new Esp32Error("noConnection");
    }
    if (loader.chip.CHIP_NAME !== "ESP32") {
      await restartEsp32(port);
      throw new Esp32Error("wrongChip", loader.chip.CHIP_NAME);
    }

    try {
      await loader.writeFlash({
        fileArray: [{ data: image, address: 0 }],
        flashMode: "keep",
        flashFreq: "keep",
        flashSize: "keep",
        eraseAll: false,
        compress: true,
        calculateMD5Hash: md5Hex, /* compared with what the chip reads back */
        reportProgress: (_file, written, total) =>
          onProgress(written < total ? "writing" : "verifying", written / total),
      });
      await restartEsp32(port);
    } catch (error) {
      console.error(error);
      throw new Esp32Error("writeFailed", error.message);
    }
  } finally {
    await transport.disconnect().catch(() => {});
  }
}

/* Pulse EN through RTS with DTR released, so the chip starts the new firmware. Done
 * here because esptool-js 0.7.1 "hard_reset" only releases RTS and re-asserts DTR, which
 * leaves the board in the flashing stub. */
async function restartEsp32(port) {
  await port.setSignals({ dataTerminalReady: false, requestToSend: true });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await port.setSignals({ dataTerminalReady: false, requestToSend: false });
}
