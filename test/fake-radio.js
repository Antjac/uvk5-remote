/* Injected before the page: a navigator.serial whose port behaves like the firmware.
 * Mirrors KEYBOARD_ProcessProtocolByte / KEYBOARD_Poll (keyboard.c) and K5VIEWER_Update
 * (k5viewer.c), including the blocking 38400 baud send on the Kenwood UART. */
(() => {
  const radio = window.radio = {
    usb: true, silent: false, pressed: [], overwritten: 0, pings: 0, dtr: false, noise: false, opens: 0,
    lcd: Array.from({ length: 8 }, () => new Uint8Array(128)), flags: 0,
  };
  // A pattern with no symmetry, in the ST7565 layout: one byte = 8 vertical pixels.
  radio.pixel = (x, y) => ((x * 7 + y * 13 + ((x * y) >> 3)) % 5) === 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) if (radio.pixel(x, y)) radio.lcd[y >> 3][x] |= 1 << (y & 7);

  let delta = false, meterAt = 0, rx = [], state = '', key = null, polls = 0, full = true, busyUntil = 0, out = null, timer = 0;
  const chunk = (idx) => {
    const inLine = idx % 16, src = radio.lcd[idx >> 4], bit = inLine >> 1, base = (inLine % 2) * 64;
    return Array.from({ length: 8 }, (_, j) => {
      let acc = 0;
      for (let k = 0; k < 8; k++) if (src[base + j * 8 + k] & (1 << bit)) acc |= 1 << k;
      return acc;
    });
  };
  function parse(b) {
    if (state === 'key3' || state === 'key4') {
      if (key) radio.overwritten++;
      key = { code: b, long: state === 'key4' };
      polls = 0;
      state = '';
      return;
    }
    const next = { '': { 0x55: 'ka1', 0xAA: 'k1' }, ka1: { 0xAA: 'ka2' }, ka2: { 0: 'ka3' }, k1: { 0x55: 'k2' }, k2: { 3: 'key3', 4: 'key4' } };
    if (state === 'ka3') { if (b === 0) radio.pings++; state = ''; return; }
    state = (next[state] || {})[b] || '';
  }
  function update(all) {
    // A key or the S-meter changes part of the screen only.
    const ids = all ? [...Array(128).keys()] : Array.from({ length: 25 }, (_, i) => i * 5);
    const body = ids.flatMap((i) => [i, ...chunk(i)]);
    const frame = [0xF0 | radio.flags, 0xAA, 0x55, 2, body.length >> 8, body.length & 255, ...body, 0x0A];
    if (radio.noise) frame.unshift(0xAA, 0x12, 0xAA, 0x55, 9, 0xFF, 0xFF);
    // Deliver in uneven pieces, as a serial port does.
    for (let i = 0; i < frame.length; i += 61) {
      const piece = new Uint8Array(frame.slice(i, i + 61)), to = out;
      if (radio.usb) to.enqueue(piece);
      else setTimeout(() => { try { to.enqueue(piece); } catch { /* closed */ } }, (i + piece.length) * 10 / 38.4);   // wire speed
    }
    if (!radio.usb) busyUntil = performance.now() + frame.length * 10 / 38.4;
  }
  function tick() {
    if (performance.now() < busyUntil) return;      // main loop blocked by UART_Send
    rx.splice(0).forEach(parse);
    if (key && ++polls >= (key.long ? 45 : 5)) { radio.pressed.push((key.long ? 'L' : '') + key.code); key = null; delta = true; }
    if (!radio.usb && performance.now() > meterAt) { meterAt = performance.now() + 500; delta = true; }
    if (!key && radio.pings && !radio.silent && radio.dtr && (full || delta)) { const all = full; full = delta = false; update(all); }
  }
  radio.redraw = () => { full = true; };
  const port = new EventTarget();
  Object.assign(port, {
    readable: null, writable: null,
    getInfo: () => (radio.builtin ? {} : radio.usb ? { usbVendorId: 0x36B7, usbProductId: 0xFFFF } : { usbVendorId: 0x1A86, usbProductId: 0x7523 }),
    async open(options) {
      radio.baud = options.baudRate; radio.opens++; rx = []; state = ''; key = null; full = true; busyUntil = 0; radio.pings = 0;
      port.readable = new ReadableStream({ start(c) { out = c; }, cancel() { port.readable = null; } });
      port.writable = new WritableStream({ write(bytes) { rx.push(...bytes); } });
      timer = setInterval(tick, 10);
    },
    async setSignals(s) { radio.dtr = s.dataTerminalReady; },
    async close() {
      if ((port.readable && port.readable.locked) || port.writable.locked) throw new Error('stream still locked');
      clearInterval(timer); port.readable = port.writable = null; radio.closed = true;
    },
  });
  radio.unplug = () => { clearInterval(timer); const c = out; port.readable = null; c.error(new Error('lost')); };
  const serial = new EventTarget();
  serial.requestPort = async () => port;
  radio.replug = () => {
    const e = new Event('connect'); Object.defineProperty(e, 'target', { value: port }); serial.dispatchEvent(e);
  };

  // The same radio as a USB device, for the Android path.
  const usb = new EventTarget();
  usb.requestDevice = async ({ filters }) => {
    const vendorId = radio.usb ? 0x36B7 : 0x1A86, productId = radio.usb ? 0xFFFF : 0x7523;
    if (!filters.some((f) => f.vendorId === vendorId && f.productId === productId)) throw new DOMException('none', 'NotFoundError');
    const ends = (i, o) => [{ type: 'bulk', direction: 'in', endpointNumber: i }, { type: 'bulk', direction: 'out', endpointNumber: o }];
    const claimed = new Set();
    let reader = null, baud = 0;
    const settle = (r) => ({ status: 'ok', data: r.value && new DataView(r.value.buffer) });
    return {
      vendorId, productId, configuration: null,
      async open() {},
      async selectConfiguration() {
        this.configuration = { interfaces: radio.usb
          ? [{ interfaceNumber: 0, alternate: { interfaceClass: 2, endpoints: [{ type: 'interrupt', direction: 'in', endpointNumber: 3 }] } },
            { interfaceNumber: 1, alternate: { interfaceClass: 10, endpoints: ends(1, 2) } }]
          : [{ interfaceNumber: 0, alternate: { interfaceClass: 255, endpoints: ends(2, 2) } }] };
      },
      async claimInterface(n) { claimed.add(n); },
      async controlTransferIn() { return { status: 'ok', data: new DataView(new Uint8Array([0x31, 0]).buffer) }; },
      async controlTransferOut({ requestType, request, value, index }, data) {
        if (requestType === 'class' && !claimed.has(index)) throw new Error('interface not claimed');
        if (request === 0x20) baud = new DataView(data.buffer).getUint32(0, true);
        if (request === 0x9A && value === 0x1312 && index === 0x6483) baud = 38400;
        if (request === 0x22) radio.dtr = !!(value & 1);
        if (request === 0xA4) radio.dtr = !(value & 0x20);
        if (baud && !reader) { await port.open({ baudRate: baud }); reader = port.readable.getReader(); }
        return { status: 'ok' };
      },
      async transferIn() { const r = await reader.read(); if (r.done) throw new Error('closed'); return settle(r); },
      async transferOut(ep, bytes) { const w = port.writable.getWriter(); await w.write(bytes); w.releaseLock(); },
      async close() { if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); reader = null; await port.close(); } },
    };
  };
  Object.defineProperty(navigator, 'usb', { value: usb, configurable: true });
  Object.defineProperty(navigator, 'serial', { value: serial, configurable: true });
})();
