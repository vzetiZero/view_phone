/** Splits a multipart/x-mixed-replace MJPEG stream into JPEG frames. */

const MAX_BUFFER = 8 * 1024 * 1024;
const HEADER_END = Buffer.from('\r\n\r\n');

/** The boundary from a `multipart/x-mixed-replace; boundary=...` content type, without leading dashes. */
export function boundaryOf(contentType: string): string | null {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const b = m?.[1] ?? m?.[2];
  return b ? b.replace(/^--/, '') : null;
}

export class MjpegParser {
  private readonly marker: Buffer;
  private buf: Buffer = Buffer.alloc(0);

  constructor(contentType: string) {
    const b = boundaryOf(contentType);
    if (!b) throw new Error(`Không có boundary trong "${contentType}"`);
    this.marker = Buffer.from('--' + b);
  }

  /** Feeds bytes; returns every complete frame found so far. */
  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const frames: Buffer[] = [];
    for (;;) {
      const start = this.buf.indexOf(this.marker);
      if (start < 0) {
        // keep a tail that could be the start of a marker
        this.buf = this.buf.subarray(Math.max(0, this.buf.length - this.marker.length));
        break;
      }
      const headStart = start + this.marker.length;
      const headEnd = this.buf.indexOf(HEADER_END, headStart);
      if (headEnd < 0) { this.buf = this.buf.subarray(start); break; }
      const head = this.buf.subarray(headStart, headEnd).toString('latin1');
      const bodyStart = headEnd + HEADER_END.length;
      const len = /content-length:\s*(\d+)/i.exec(head);
      let bodyEnd: number;
      let next: number;
      if (len) {
        bodyEnd = bodyStart + Number(len[1]);
        if (bodyEnd > this.buf.length) { this.buf = this.buf.subarray(start); break; }
        next = bodyEnd;
      } else {
        const nb = this.buf.indexOf(this.marker, bodyStart);
        if (nb < 0) { this.buf = this.buf.subarray(start); break; }
        bodyEnd = nb;
        next = nb;
      }
      let body = this.buf.subarray(bodyStart, bodyEnd);
      // trailing CRLF before the next boundary is not part of the image
      while (body.length && (body[body.length - 1] === 0x0a || body[body.length - 1] === 0x0d)) body = body.subarray(0, -1);
      if (body.length > 2 && body[0] === 0xff && body[1] === 0xd8) frames.push(Buffer.from(body));
      this.buf = this.buf.subarray(next);
    }
    if (this.buf.length > MAX_BUFFER) {
      // something is wrong with this part: drop it and resync on the next boundary
      const nb = this.buf.indexOf(this.marker, 1);
      this.buf = nb > 0 ? this.buf.subarray(nb) : Buffer.alloc(0);
    }
    return frames;
  }
}

/** Writes one part of a multipart/x-mixed-replace response. */
export function mjpegPart(boundary: string, jpeg: Buffer): Buffer {
  const head = `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`;
  return Buffer.concat([Buffer.from(head, 'latin1'), jpeg, Buffer.from('\r\n')]);
}
