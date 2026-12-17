# ScratchJr firmware

Prepara el firmware con nombre Bluetooth y configuración propios: para Bots & Blocks (ESP32) lo carga en la placa por USB; para micro:bit descarga un `.hex` listo para copiar.

Sitio: https://smartteamok.github.io/scratchJr-firmware/

## Variantes

La web ofrece tres placas:

- **Bots & Blocks** (`docs/firmware/scratchjr-esp32-base.bin`): hub ESP32 **V0.0.3** con módulos IIC externos. Misma configuración que el mb-kit, más una tercera tira de LED. No hay que cargarlo en un hub V0.0.2, que tiene otro cableado.
- **Classic micro:bit** (`docs/firmware/scratchjr-microbit-base.hex`): sensores y matriz LED integrados.
- **mb-kit (IIC modules)** (`docs/firmware/scratchjr-mbkit-base.hex`): módulos IIC externos con sensores configurables.

En todos los casos el navegador parchea el archivo localmente (nada se sube a un servidor).

## Cargar el ESP32 desde la web

El botón **Cargar en la placa** graba el ESP32 por USB con Web Serial. Necesita Chrome o Edge en una computadora, y que la página se abra por `https://` o en `localhost`. Si la placa no responde, hay que revisar que esté encendida y reintentar; si tiene botón BOOT, manteniéndolo apretado.

El código está en `docs/esp32.js` y usa `esptool-js`, la librería oficial de Espressif, incluida en `docs/lib/esptool-js/`. Después de escribir, compara lo que quedó en la placa con lo enviado.

**Descargar .bin** baja esa misma imagen, para grabarla con `esptool`: `esptool.py --chip esp32 write_flash 0x0 archivo.bin`.

## Probar la web localmente

```bash
python -m http.server 8000 --directory docs
```

Y abrir `http://localhost:8000`. Abriendo `index.html` directo no funciona: el navegador no deja leer los archivos base.

## Nombre Bluetooth y prefijo `sjr-`

El prefijo `sjr-` es obligatorio: la app ScratchJr lo usa para filtrar dispositivos. Es **transparente** para el usuario —no se escribe ni se ve en la web ni en la pantalla de la placa— pero siempre queda embebido en el nombre BLE anunciado. El usuario solo escribe el sufijo (hasta 16 caracteres ASCII).

## Configuración de sensores (Bots & Blocks y mb-kit)

Al elegir una de esas placas se habilita un panel con los tunables del kit (umbrales de cerca/luz/húmedo, polaridad de humedad, potencia PWM de motores, unidad de tiempo de motion/wait, brillo del anillo, paso de animación, swap e inversión de motores). El umbral de sonido se mide en cuentas del conversor de cada placa: el mismo número no equivale al mismo volumen en Bots & Blocks que en el mb-kit. Esos valores se escriben en un bloque de configuración embebido en el binario (magic `SJRMBK01` + CRC-32). El layout es la fuente de verdad compartida con el firmware: ver `MBKIT-GUIDE.md §6.1` en el repo `ScratchJr-Backend`.

## Actualizar firmware base

Los `.hex` base se copian automáticamente desde el repo `ScratchJr-Backend` al compilar cada variante (post-build de CMake) a `docs/firmware/`. Ambos deben conservar el slot de 20 bytes `sjr-` + espacios para el parcheo del nombre; el de mb-kit además lleva el bloque `SJRMBK01`.

El `.bin` del ESP32 se actualiza desde `ScratchJr-Backend` con `python -m platformio run -d firmware/esp32 -t publish_web`. Tiene que conservar el nombre por defecto `sjr-esp-01` (constante `ESP32_DEFAULT_NAME` en `docs/app.js`) y el bloque `SJRMBK01`.
