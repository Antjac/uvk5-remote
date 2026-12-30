'use strict';
/* A Web Serial look-alike on top of WebUSB, for Android, where Chrome does not list every
 * USB serial device. Knows the radio's own USB-C port (CDC-ACM) and the CH340 found in
 * Kenwood cables, set up as the Linux ch341 driver does. Fixed at 38400 baud, 8N1. */
class UsbPort {
  static FILTERS = [
    { vendorId: 0x36B7, productId: 0xFFFF },
    { vendorId: 0x1A86, productId: 0x7523 },
    { vendorId: 0x1A86, productId: 0x7522 },
    { vendorId: 0x1A86, productId: 0x5523 },
  ];

  static async request() {
    return new UsbPort(await navigator.usb.requestDevice({ filters: UsbPort.FILTERS }));
  }

  constructor(device) {
    this.device = device;
    this.readable = this.writable = null;
  }

  getInfo() {
    return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
  }

  async open() {
    const d = this.device;
    await d.open();
    try {
      if (!d.configuration) await d.selectConfiguration(1);
      const interfaces = d.configuration.interfaces;
      const data = interfaces.find((i) => ['in', 'out'].every((dir) => this.bulk(i, dir)));
      if (!data) throw new Error('no serial interface on this device');
      this.cdc = interfaces.find((i) => i.alternate.interfaceClass === 2);
      if (this.cdc) await d.claimInterface(this.cdc.interfaceNumber);
      await d.claimInterface(data.interfaceNumber);
      if (this.cdc) {
        // SET_LINE_CODING: 38400 baud, 1 stop bit, no parity, 8 bits
        await this.control('class', 0x20, 0, this.cdc.interfaceNumber, new Uint8Array([0x00, 0x96, 0, 0, 0, 0, 8]));
      } else await this.setUpCh340();
      this.start(this.bulk(data, 'in').endpointNumber, this.bulk(data, 'out').endpointNumber);
    } catch (error) {
      await d.close().catch(() => {});
      throw error;
    }
  }

  bulk(iface, direction) {
    return iface.alternate.endpoints.find((e) => e.type === 'bulk' && e.direction === direction);
  }

  async control(requestType, request, value, index, data) {
    const setup = { requestType, recipient: requestType === 'class' ? 'interface' : 'device', request, value, index };
    const { status } = await this.device.controlTransferOut(setup, data);
    if (status !== 'ok') throw new Error(`the adapter refused its settings (${status})`);
  }

  async setUpCh340() {
    const { data } = await this.device.controlTransferIn(
      { requestType: 'vendor', recipient: 'device', request: 0x5F, value: 0, index: 0 }, 2);
    const version = data && data.byteLength ? data.getUint8(0) : 0x31;
    await this.control('vendor', 0xA1, 0, 0);
    // 38400 baud; bit 7 delivers bytes at once instead of by packets of 32.
    await this.control('vendor', 0x9A, 0x1312, version > 0x27 ? 0x6483 : 0x6403);
    if (version >= 0x30) await this.control('vendor', 0x9A, 0x2518, 0xC3);
  }

  async setSignals({ dataTerminalReady: dtr, requestToSend: rts }) {
    if (this.cdc) await this.control('class', 0x22, (dtr ? 1 : 0) | (rts ? 2 : 0), this.cdc.interfaceNumber);
    else await this.control('vendor', 0xA4, 0xFFFF & ~((dtr ? 0x20 : 0) | (rts ? 0x40 : 0)), 0);
  }

  start(input, output) {
    const d = this.device;
    let open = true;
    const pump = async (controller) => {
      // Several reads wait at once: the radio blocks until each small packet is taken.
      const reads = [];
      try {
        while (open) {
          while (reads.length < 8) {
            const read = d.transferIn(input, 64);
            read.catch(() => {});
            reads.push(read);
          }
          const { data, status } = await reads.shift();
          if (!open) return;
          if (status === 'stall') await d.clearHalt('in', input);
          if (data && data.byteLength) controller.enqueue(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        }
      } catch (error) {
        if (!open) return;
        open = false;
        this.readable = null;
        controller.error(error);
      }
    };
    this.readable = new ReadableStream({
      start: (controller) => { pump(controller); },
      cancel: () => { open = false; this.readable = null; },
    });
    this.writable = new WritableStream({ write: async (bytes) => { await d.transferOut(output, bytes); } });
  }

  async close() {
    this.readable = this.writable = null;
    try { await this.setSignals({}); } catch { /* unplugged */ }
    await this.device.close();   // also ends the waiting reads
  }
}
