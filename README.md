# UV-K5 Remote

**App: <https://antjac.github.io/uvk5-remote/>**

A web app that controls a Quansheng UV-K5 V3 / UV-K1 over its cable: live screen, full keypad,
direct frequency entry, favourites, shortcuts and screenshots. It installs on Android and on
computers, works offline, and needs no account; nothing leaves your device.

## Requirements

- F4HWN **Fusion** firmware, or any build with `ENABLE_FEAT_F4HWN_K5VIEWER`. The stock firmware has
  no remote control.
- Chrome or Edge on a computer, or Chrome on Android. iPhones have no access to USB serial ports.
- A USB-C data cable, or a USB / Kenwood programming cable. A phone may need a USB OTG adapter.

## Install and use

1. Open the app and press **Install app**, or use the browser menu: *Add to Home screen* on
   Android, *Install* on a computer. Installing is optional.
2. Plug in the cable and switch the radio on.
3. Press **Connect** and pick the radio or the cable.

On Android the app talks to the USB device itself (WebUSB). It knows the radio's own USB-C port and
CH340 cables; for anything else, try **Other port**.

To run it from a copy of this repository, open `index.html`, or, to install it, serve the folder:
`python -m http.server 8000 --bind 127.0.0.1`, then <http://localhost:8000>.

Only one program can use the port: close CHIRP or UV Studio first.

## Limits

- **No PTT.** The firmware blocks it over serial, because a cable cannot guarantee the release. Side
  keys and radio apps can still transmit if configured to (1750 Hz tone, beacon).
- **No audio.** The cable carries only the screen and keys.
- Frequencies are typed on the radio's keypad: main screen, VFO mode, whole kHz, below 1 GHz. The
  radio rounds to its step: 446.00625 becomes 446.006, which a 12.5 kHz step puts back on 446.00625.
- The Kenwood cable runs at 38400 baud, so the screen and keys are slower than over USB-C.

## Test

`node test/run.js` drives the page in headless Chrome against a simulated radio: both links,
the Android path, and installation.

## Status

Used on a real radio from a computer with a Kenwood (CH340) cable. USB-C and Android have only been
tested against the simulated radio so far.

## License

Apache-2.0. The serial protocol is that of the
[F4HWN firmware](https://github.com/armel/uv-k1-k5v3-firmware-custom).
