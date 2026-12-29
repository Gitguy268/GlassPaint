/**
 * Finds and blurs faces. The model is YuNet (MIT), see MODELS.md.
 */

/** Side of the square the model takes. */
const SIZE = 640;
const MIN_SCORE = 0.6;

/**
 * Raw model outputs to faces, in model pixels. The arithmetic is OpenCV's
 * FaceDetectorYN: one prior per cell, offsets in cells, sizes as exponents.
 */
function decode(out) {
	const faces = [];
	for (const stride of [8, 16, 32]) {
		const cols = SIZE / stride;
		const cls = out[`cls_${stride}`].data;
		const obj = out[`obj_${stride}`].data;
		const box = out[`bbox_${stride}`].data;
		const kps = out[`kps_${stride}`].data;
		for (let i = 0; i < cols * cols; i++) {
			const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
			if (score < MIN_SCORE) continue;
			const col = i % cols;
			const row = (i - col) / cols;
			const width = Math.exp(box[i * 4 + 2]) * stride;
			const height = Math.exp(box[i * 4 + 3]) * stride;
			faces.push({
				x: (col + box[i * 4]) * stride - width / 2,
				y: (row + box[i * 4 + 1]) * stride - height / 2,
				width,
				height,
				score,
				// Eye, eye, nose, mouth corner, mouth corner; the image's left first.
				landmarks: [0, 1, 2, 3, 4].map((k) => ({
					x: (col + kps[i * 10 + k * 2]) * stride,
					y: (row + kps[i * 10 + k * 2 + 1]) * stride,
				})),
			});
		}
	}
	return dedupe(faces);
}

/** Keep the surest of every group of boxes that cover the same face. */
function dedupe(faces) {
	const kept = [];
	for (const f of faces.sort((a, b) => b.score - a.score)) {
		const same = kept.some((k) => {
			const w = Math.min(f.x + f.width, k.x + k.width) - Math.max(f.x, k.x);
			const h = Math.min(f.y + f.height, k.y + k.height) - Math.max(f.y, k.y);
			if (w <= 0 || h <= 0) return false;
			const a = f.width * f.height;
			const b = k.width * k.height;
			return (w * h) / (a + b - w * h) > 0.3 || (w * h) / Math.min(a, b) > 0.6;
		});
		if (!same) kept.push(f);
	}
	return kept;
}

/** Evenly spaced starts of tiles that cover `length` with at least a quarter overlap. */
function starts(length, tile) {
	if (length <= tile) return [0];
	const n = Math.ceil((length - tile) / (tile * 0.75));
	return Array.from({ length: n + 1 }, (_, i) => Math.round((i * (length - tile)) / n));
}

/**
 * Every face in a canvas or image, largest first, in its own pixels.
 *
 * @param {canvas} image
 * @param {function} run (Float32Array) => Promise of the model's outputs, see AI_runtime_class.load_face_model()
 *
 * The model sees 640 px, so a large photo is also searched in overlapping
 * tiles; otherwise the small faces in a group photo are missed.
 */
export async function findFaces(image, run) {
	const { width, height } = image;
	const longest = Math.max(width, height);
	const areas = [{ x: 0, y: 0, size: longest }];
	if (longest > 1280) {
		// shortcut: at most about 16 tiles, so faces under 1% of a very large photo are missed; use more tiles if that matters.
		const size = Math.max(1280, Math.ceil(longest / 3));
		for (const y of starts(height, size)) for (const x of starts(width, size)) areas.push({ x, y, size });
	}

	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = SIZE;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	ctx.imageSmoothingQuality = 'high';
	const found = [];
	for (const [n, area] of areas.entries()) {
		const scale = Math.min(1, SIZE / area.size);
		ctx.fillRect(0, 0, SIZE, SIZE);
		ctx.drawImage(image, -area.x * scale, -area.y * scale, width * scale, height * scale);
		const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
		const input = new Float32Array(3 * SIZE * SIZE); // blue, green, red planes, 0-255
		for (let p = 0; p < SIZE * SIZE; p++) {
			for (let c = 0; c < 3; c++) input[c * SIZE * SIZE + p] = data[p * 4 + 2 - c];
		}
		for (const f of decode(await run(input))) {
			const face = {
				x: f.x / scale + area.x,
				y: f.y / scale + area.y,
				width: f.width / scale,
				height: f.height / scale,
				score: f.score,
				landmarks: f.landmarks.map((l) => ({ x: l.x / scale + area.x, y: l.y / scale + area.y })),
			};
			// A face cut by a tile edge is seen whole in the next tile or in the full image.
			const cut = n > 0 && (
				(area.x > 0 && face.x < area.x + 2)
				|| (area.y > 0 && face.y < area.y + 2)
				|| (area.x + area.size < width && face.x + face.width > area.x + area.size - 2)
				|| (area.y + area.size < height && face.y + face.height > area.y + area.size - 2));
			if (!cut) found.push(face);
		}
	}
	return dedupe(found).sort((a, b) => b.width * b.height - a.width * a.height);
}

/**
 * Makes faces unrecognizable. Every face is reduced to at most 8 blocks across, the limit UniFace
 * (MIT, https://github.com/yakhyo/uniface) uses, because recognition still matches faces shown in more blocks.
 *
 * @param {canvas} source
 * @param {array} faces result of findFaces(source)
 * @param {int} w result width
 * @param {int} h result height
 * @param {number} strength 0-100
 * @returns {canvas}
 */
export function blurFaces(source, faces, w, h, strength) {
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d');
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(source, 0, 0, w, h);

	const blocks = Math.round(8 - 5 * strength / 100);
	const small = document.createElement('canvas');
	const small_ctx = small.getContext('2d');
	const sx = w / source.width;
	const sy = h / source.height;
	for (const f of faces) {
		//ellipse with room for hair, chin and ears
		const cx = f.x + f.width / 2;
		const cy = f.y + f.height / 2;
		const rx = f.width * 0.7;
		const ry = f.height * 0.7;
		//only pixels of the image: transparent ones from outside would let the face shine through
		const x = Math.max(0, Math.floor(cx - rx) - 1);
		const y = Math.max(0, Math.floor(cy - ry) - 1);
		const width = Math.min(source.width, Math.ceil(cx + rx) + 1) - x;
		const height = Math.min(source.height, Math.ceil(cy + ry) + 1) - y;
		const block = Math.max(width, height) / blocks;
		small.width = Math.max(1, Math.round(width / block));
		small.height = Math.max(1, Math.round(height / block));
		small_ctx.imageSmoothingQuality = 'high';
		small_ctx.drawImage(source, x, y, width, height, 0, 0, small.width, small.height);

		//cut the face out and add the blur in its place, so nothing of it is left under a transparent image either
		ctx.save();
		ctx.beginPath();
		ctx.ellipse(cx * sx, cy * sy, rx * sx, ry * sy, 0, 0, Math.PI * 2);
		ctx.clip();
		ctx.globalCompositeOperation = 'destination-out';
		ctx.fillRect(0, 0, w, h);
		ctx.globalCompositeOperation = 'lighter';
		ctx.drawImage(small, x * sx, y * sy, width * sx, height * sy);
		ctx.restore();
	}
	return canvas;
}
