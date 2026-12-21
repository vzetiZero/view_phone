import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MjpegParser, boundaryOf, mjpegPart } from '../src/mjpeg.ts';

const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(50 + n, n), Buffer.from([0xff, 0xd9])]);
const partNoLength = (b: string, j: Buffer) =>
  Buffer.concat([Buffer.from(`--${b}\r\nContent-Type: image/jpeg\r\n\r\n`), j, Buffer.from('\r\n')]);

test('boundaryOf reads quoted, plain and dash-prefixed boundaries', () => {
  assert.equal(boundaryOf('multipart/x-mixed-replace; boundary=frame'), 'frame');
  assert.equal(boundaryOf('multipart/x-mixed-replace;boundary="ab cd"'), 'ab cd');
  assert.equal(boundaryOf('multipart/x-mixed-replace; boundary=--xyz'), 'xyz');
  assert.equal(boundaryOf('image/jpeg'), null);
});

test('three frames in one chunk come out as three JPEGs', () => {
  const p = new MjpegParser('multipart/x-mixed-replace; boundary=frame');
  const data = Buffer.concat([mjpegPart('frame', jpeg(1)), mjpegPart('frame', jpeg(2)), mjpegPart('frame', jpeg(3))]);
  const out = p.push(data);
  assert.equal(out.length, 3);
  assert.deepEqual(out[1], jpeg(2));
});

test('a frame split across chunks comes out once it is complete', () => {
  const p = new MjpegParser('multipart/x-mixed-replace; boundary=frame');
  const data = mjpegPart('frame', jpeg(7));
  assert.equal(p.push(data.subarray(0, 40)).length, 0);
  const out = p.push(data.subarray(40));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], jpeg(7));
});

test('parts without Content-Length end at the next boundary', () => {
  const p = new MjpegParser('multipart/x-mixed-replace; boundary=--b');
  const out1 = p.push(partNoLength('b', jpeg(4)));
  assert.equal(out1.length, 0, 'waits for the next boundary');
  const out2 = p.push(Buffer.from('--b\r\n'));
  assert.equal(out2.length, 1);
  assert.deepEqual(out2[0], jpeg(4));
});

test('byte-by-byte feeding still yields every frame', () => {
  const p = new MjpegParser('multipart/x-mixed-replace; boundary=frame');
  const data = Buffer.concat([mjpegPart('frame', jpeg(1)), mjpegPart('frame', jpeg(2))]);
  const out: Buffer[] = [];
  for (const byte of data) out.push(...p.push(Buffer.from([byte])));
  assert.equal(out.length, 2);
});

test('a runaway part is dropped and parsing resumes at the next boundary', () => {
  const p = new MjpegParser('multipart/x-mixed-replace; boundary=frame');
  p.push(Buffer.from('--frame\r\nContent-Type: image/jpeg\r\n\r\n'));
  p.push(Buffer.alloc(9 * 1024 * 1024, 1));
  const out = p.push(mjpegPart('frame', jpeg(5)));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], jpeg(5));
});
