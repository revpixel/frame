// Helpers for driving the result viewer in tests: open a capture of short.html,
// work in the page's CSS pixels whatever the screen scale, and read back what
// Save and Copy produce.
import assert from "node:assert/strict";
import { openFixture, capture, waitForResult, size, pixel } from "./harness.mjs";

/**
 * Opens a visible capture of short.html and returns helpers that work in the
 * page's CSS pixels, whatever the screen scale.
 */
export async function open() {
	const { tabId, page } = await openFixture("short.html");
	const vw = await page.evaluate(() => innerWidth);
	assert.deepEqual(await capture(tabId, "visible"), { ok: true });
	const result = await waitForResult();
	await result.evaluate(() => document.fonts.ready);
	const s = (await size(result)).w / vw; // image px per page CSS px

	const screen = async (x, y) => {
		const b = await result.$eval("#overlay", (o) => {
			const r = o.getBoundingClientRect();
			return { x: r.left, y: r.top, w: r.width };
		});
		const k = b.w / (await size(result)).w;
		return [b.x + x * s * k, b.y + y * s * k];
	};
	const drag = async (from, to, via = []) => {
		await result.mouse.move(...(await screen(...from)));
		await result.mouse.down();
		for (const p of [...via, to]) await result.mouse.move(...(await screen(...p)), { steps: 4 });
		await result.mouse.up();
	};
	const click = async (x, y) => result.mouse.click(...(await screen(x, y)));
	const px = (x, y) => pixel(result, x * s, y * s);
	const annotate = async (shape, { color, width, size: textSize } = {}) => {
		if (!(await result.$eval("#annotate", (b) => b.classList.contains("active")))) await result.click("#annotate");
		await result.click(`#shapes [data-shape="${shape}"]`);
		if (color) await result.click(`#colors [data-color="${color}"]`);
		if (width) await result.click(`#widths [data-width="${width}"]`);
		if (textSize) await result.click(`#sizes [data-size="${textSize}"]`);
	};
	/** Bounding box (image px) of pixels near `rgb` inside a region given in CSS px. */
	const extent = (rgb, [x, y, w, h], tol = 60) =>
		result.evaluate(
			(rgb, x, y, w, h, tol) => {
				const d = document.getElementById("view").getContext("2d").getImageData(x, y, w, h).data;
				let n = 0, top = Infinity, bottom = -1, left = Infinity, right = -1;
				for (let j = 0; j < h; j++)
					for (let i = 0; i < w; i++) {
						const o = (j * w + i) * 4;
						if (Math.abs(d[o] - rgb[0]) + Math.abs(d[o + 1] - rgb[1]) + Math.abs(d[o + 2] - rgb[2]) <= tol) {
							n++;
							top = Math.min(top, j);
							bottom = Math.max(bottom, j);
							left = Math.min(left, i);
							right = Math.max(right, i);
						}
					}
				return { n, h: bottom - top + 1, w: right - left + 1 };
			},
			rgb, Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s), tol,
		);
	return { tabId, page, result, s, drag, click, px, annotate, extent, screen };
}

/** Intercepts Save (download link) and Copy (clipboard) so the output can be decoded. */
export const intercept = (result) =>
	result.evaluate(() => {
		window.__saved = [];
		HTMLAnchorElement.prototype.click = function () {
			window.__saved.push({ name: this.download, href: this.href });
		};
		navigator.clipboard.write = async (items) => {
			window.__clip = await items[0].getType("image/png");
		};
	});

/** Decodes a blob in the page and samples pixels at image coordinates. */
export const sampleBlob = (result, expr, points) =>
	result.evaluate(
		async (expr, points) => {
			const blob = expr === "clip" ? window.__clip : await (await fetch(window.__saved.at(-1).href)).blob();
			const bmp = await createImageBitmap(blob);
			const c = new OffscreenCanvas(bmp.width, bmp.height);
			const g = c.getContext("2d");
			g.drawImage(bmp, 0, 0);
			const bytes = new Uint8Array(await blob.arrayBuffer());
			return {
				type: blob.type,
				w: bmp.width,
				h: bmp.height,
				name: expr === "clip" ? null : window.__saved.at(-1).name,
				head: [...bytes.subarray(0, 16)],
				text: new TextDecoder("latin1").decode(bytes),
				webpXmpFlag: blob.type === "image/webp" && String.fromCharCode(...bytes.subarray(12, 16)) === "VP8X" && (bytes[20] & 0x04) === 0x04,
				px: points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]),
			};
		},
		expr,
		points,
	);

