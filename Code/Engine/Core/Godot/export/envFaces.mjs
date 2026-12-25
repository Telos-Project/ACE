// A Babylon `.env` (a prefiltered environment: a header, a JSON manifest, then PNG pictures whose alpha is the divisor of the colour, "RGBD") read down to
// the six faces of its sharpest level, as plain 8-bit PNG pictures. The engines read pictures and not this format, so the exporters do this once.
// (Each adapter's exporter carries a copy of this file: the adapters are separate packages.)
import zlib from "node:zlib";

const MAGIC = [0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36];
// the order the pictures are stored in is the one of a GL cube
export const ENV_FACES = ["px", "nx", "py", "ny", "pz", "nz"];

export const isEnv = buf => buf.length > 16 && MAGIC.every((b, i) => buf[i] === b);

function unpng(buf) {
	let p = 8, w = 0, h = 0, depth = 0, type = 0;
	const parts = [];
	while (p < buf.length) {
		const len = buf.readUInt32BE(p), kind = buf.toString("latin1", p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
		if (kind === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; type = body[9]; }
		else if (kind === "IDAT") parts.push(body);
		p += 12 + len;
	}
	if (depth !== 8 || (type !== 6 && type !== 2)) throw new Error("a picture of the environment is not 8-bit RGB(A)");
	const bpp = type === 6 ? 4 : 3, stride = w * bpp;
	const raw = zlib.inflateSync(Buffer.concat(parts)), out = Buffer.alloc(h * stride);
	for (let y = 0; y < h; y++) {
		const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? out[dst + x - bpp] : 0, b = y ? out[dst - stride + x] : 0, c = x >= bpp && y ? out[dst - stride + x - bpp] : 0;
			let v = raw[src + x];
			if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
			else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
			out[dst + x] = v & 255;
		}
	}
	return { w, h, bpp, data: out };
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(kind, body) {
	const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(kind, 4, "latin1");
	const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0);
	return Buffer.concat([head, body, tail]);
}
function png(w, h, rgb) {
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
	const raw = Buffer.alloc(h * (w * 3 + 1));
	for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The six faces (by name px nx py ny pz nz) of the sharpest level, each a PNG Buffer. */
export function envFaces(buf) {
	if (!isEnv(buf)) throw new Error("not an environment file");
	let end = MAGIC.length; while (buf[end] !== 0) end++;
	const manifest = JSON.parse(buf.toString("utf8", MAGIC.length, end));
	const base = end + 1, levels = manifest.specular && manifest.specular.mipmaps;
	if (!levels || levels.length < 6) throw new Error("the environment holds no specular pictures");
	const faces = {};
	ENV_FACES.forEach((name, i) => {
		const m = levels[i], pic = unpng(buf.subarray(base + m.position, base + m.position + m.length));
		const rgb = Buffer.alloc(pic.w * pic.h * 3);
		// (the pictures are stored upside down for a cube of the other handedness: the faces a game names are right way up)
		for (let o = 0; o < pic.w * pic.h; o++) {
			const k = (pic.h - 1 - Math.floor(o / pic.w)) * pic.w + (o % pic.w);
			const a = pic.bpp === 4 ? Math.max(pic.data[k * 4 + 3], 1) / 255 : 1;
			for (let c = 0; c < 3; c++) {
				// the colour is stored as gamma 2.2 and divided by the alpha; shown, it is gamma-encoded again, and what is brighter than the screen goes to white
				const lin = Math.pow(pic.data[k * pic.bpp + c] / 255, 2.2) / a;
				rgb[o * 3 + c] = Math.round(Math.min(1, lin) ** (1 / 2.2) * 255);
			}
		}
		faces[name] = png(pic.w, pic.h, rgb);
	});
	return faces;
}

// ---------------------------------------------------------------- a Radiance .hdr (RGBE), an equirectangular panorama

export const isHdr = buf => buf.length > 10 && buf.toString("latin1", 0, 2) === "#?";

function unhdr(buf) {
	// the header: lines up to an empty one, then the size ("-Y h +X w": rows from the top, columns from the left)
	let p = 0; const line = () => { let e = buf.indexOf(10, p); const s = buf.toString("latin1", p, e); p = e + 1; return s; };
	line(); while (line().trim() !== "") { /* FORMAT, EXPOSURE ... */ }
	const m = /^([-+])Y\s+(\d+)\s+([-+])X\s+(\d+)/.exec(line().trim());
	if (!m) throw new Error("an .hdr with an orientation this reader does not know");
	const h = +m[2], w = +m[4], flipY = m[1] === "+", flipX = m[3] === "-";
	const rgbe = Buffer.alloc(w * h * 4);
	for (let y = 0; y < h; y++) {
		const row = y * w * 4;
		if (w >= 8 && w < 32768 && buf[p] === 2 && buf[p + 1] === 2 && !(buf[p + 2] & 128)) {
			// run-length coded by channel
			if (((buf[p + 2] << 8) | buf[p + 3]) !== w) throw new Error("an .hdr scanline of the wrong width");
			p += 4;
			for (let c = 0; c < 4; c++) {
				let x = 0;
				while (x < w) {
					let n = buf[p++];
					if (n > 128) { n -= 128; const v = buf[p++]; while (n-- > 0) rgbe[row + 4 * x++ + c] = v; }
					else while (n-- > 0) rgbe[row + 4 * x++ + c] = buf[p++];
				}
			}
		} else {
			// flat, or the old run-length (a pixel 1 1 1 n repeats the one before n times)
			let x = 0, shift = 0;
			while (x < w) {
				const r = buf[p++], g = buf[p++], b = buf[p++], e = buf[p++];
				if (r === 1 && g === 1 && b === 1) { for (let n = e << shift; n > 0 && x < w; n--, x++) rgbe.copy(rgbe, row + 4 * x, row + 4 * (x - 1), row + 4 * x); shift += 8; }
				else { rgbe[row + 4 * x] = r; rgbe[row + 4 * x + 1] = g; rgbe[row + 4 * x + 2] = b; rgbe[row + 4 * x + 3] = e; x++; shift = 0; }
			}
		}
	}
	return { w, h, rgbe, flipY, flipX };
}

// what is brighter than the screen is rolled off rather than cut
const shoulder = v => v <= 0.8 ? v : 0.8 + 0.2 * Math.tanh((v - 0.8) / 0.2);

/** The six faces (px nx py ny pz nz), each `size` square, of a panorama; the document's axes: x right, y up, -z the way a view looks at first, which is the middle of the panorama. */
export function hdrFaces(buf, size = 512) {
	const { w, h, rgbe, flipY, flipX } = unhdr(buf);
	const lin = new Float32Array(w * h * 3);
	for (let i = 0; i < w * h; i++) { const e = rgbe[i * 4 + 3], f = e ? Math.pow(2, e - 136) : 0; for (let c = 0; c < 3; c++) lin[i * 3 + c] = rgbe[i * 4 + c] * f; }
	const at = (x, y, c) => { x = ((x % w) + w) % w; y = Math.min(h - 1, Math.max(0, y)); if (flipX) x = w - 1 - x; if (flipY) y = h - 1 - y; return lin[(y * w + x) * 3 + c]; };
	const sides = {   // centre, right and up of each face, as seen from inside
		px: [[1, 0, 0], [0, 0, 1], [0, 1, 0]], nx: [[-1, 0, 0], [0, 0, -1], [0, 1, 0]], py: [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
		ny: [[0, -1, 0], [1, 0, 0], [0, 0, -1]], pz: [[0, 0, -1], [1, 0, 0], [0, 1, 0]], nz: [[0, 0, 1], [-1, 0, 0], [0, 1, 0]] };
	const faces = {};
	for (const name of ENV_FACES) {
		const [C, R, U] = sides[name], rgb = Buffer.alloc(size * size * 3);
		for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
			const a = 2 * (i + 0.5) / size - 1, b = 1 - 2 * (j + 0.5) / size;
			const d = [0, 1, 2].map(k => C[k] + R[k] * a + U[k] * b), l = Math.hypot(d[0], d[1], d[2]);
			const fx = (0.5 + Math.atan2(d[0], -d[2]) / (2 * Math.PI)) * w - 0.5, fy = (0.5 - Math.asin(d[1] / l) / Math.PI) * h - 0.5;
			const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
			for (let c = 0; c < 3; c++) {
				const v = (at(x0, y0, c) * (1 - tx) + at(x0 + 1, y0, c) * tx) * (1 - ty) + (at(x0, y0 + 1, c) * (1 - tx) + at(x0 + 1, y0 + 1, c) * tx) * ty;
				rgb[(j * size + i) * 3 + c] = Math.round(Math.min(1, shoulder(v)) ** (1 / 2.2) * 255);
			}
		}
		faces[name] = png(size, size, rgb);
	}
	return faces;
}

/** The six faces of an environment picture, whichever of the formats it is in: a Babylon .env or a Radiance .hdr. */
export function cubeFacesOf(buf) {
	if (isEnv(buf)) return envFaces(buf);
	if (isHdr(buf)) return hdrFaces(buf);
	throw new Error("not an environment picture this exporter reads (.env, .hdr)");
}

/** Whether a location is one of those: the exporters make it into six pictures, `<stem>_px.png` and the rest. */
export const isCubeFile = location => /\.(env|hdr)$/i.test(location.split("?")[0].split("#")[0]);
