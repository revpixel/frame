import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFilename, sanitize } from "../src/lib/filename.js";
import { addMetadata, metadataFields } from "../src/lib/metadata.js";

const date = new Date(2026, 10, 25, 9, 4, 7);

test("default template", () => {
	assert.equal(buildFilename("{domain}_{date}_{time}", { url: "https://www.github.com/x", title: "t", date, mode: "full" }), "github.com_2026-11-25_09-04-07");
});

test("title and mode tokens; unknown tokens left alone", () => {
	assert.equal(buildFilename("{title} {mode} {nope}", { url: "https://a.com", title: "Hello", date, mode: "area" }), "Hello area {nope}");
});

test("reserved characters and Windows names are made safe", () => {
	assert.equal(sanitize('a<b>c:d"e/f\\g|h?i*j'), "a-b-c-d-e-f-g-h-i-j");
	assert.equal(sanitize("CON"), "_CON");
	assert.equal(sanitize("nul.txt"), "_nul.txt");
	assert.equal(sanitize("  ..trailing.. "), "trailing");
	assert.equal(sanitize(""), "frame-capture");
	assert.equal(sanitize("tab\there\nnewline"), "tabherenewline");
	assert.ok(sanitize("x".repeat(400)).length <= 150);
});

test("empty tokens don't leave double separators", () => {
	assert.equal(buildFilename("{domain}_{title}_{date}", { url: "about:blank", title: "", date }), "about_2026-11-25");
	assert.equal(buildFilename("{title}", { url: "", title: "", date }), "frame-capture");
});

test("file URLs", () => {
	assert.equal(buildFilename("{domain}", { url: "file:///C:/x.html", title: "", date }), "local-file");
});

const fields = metadataFields({ url: "https://example.com/?q=ü", title: 'A "title" <tag>', captured: new Date(Date.UTC(2026, 0, 2)) });

// Smallest valid 1x1 PNG.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

function pngChunks(bytes) {
	const v = new DataView(bytes.buffer);
	const out = [];
	for (let o = 8; o < bytes.length; ) {
		const len = v.getUint32(o);
		out.push({ type: new TextDecoder().decode(bytes.subarray(o + 4, o + 8)), data: bytes.subarray(o + 8, o + 8 + len) });
		o += 12 + len;
	}
	return out;
}

test("PNG metadata: iTXt chunks after IHDR, image chunks untouched", async () => {
	const out = new Uint8Array(await (await addMetadata(new Blob([PNG], { type: "image/png" }), "image/png", fields)).arrayBuffer());
	const chunks = pngChunks(out);
	assert.deepEqual(chunks.map((c) => c.type), ["IHDR", "iTXt", "iTXt", "iTXt", "iTXt", "IDAT", "IEND"]);
	const text = new TextDecoder().decode(chunks[2].data);
	assert.ok(text.startsWith("Source\0") && text.endsWith("https://example.com/?q=ü"));
	assert.deepEqual(pngChunks(PNG).find((c) => c.type === "IDAT").data, chunks.find((c) => c.type === "IDAT").data);
});

test("JPEG metadata: COM segment after SOI/APP0", async () => {
	const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xd9]);
	const out = new Uint8Array(await (await addMetadata(new Blob([jpeg]), "image/jpeg", fields)).arrayBuffer());
	assert.deepEqual([...out.subarray(0, 6)], [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04]);
	assert.deepEqual([...out.subarray(8, 10)], [0xff, 0xfe]);
	assert.ok(new TextDecoder().decode(out).includes("Title: A \"title\" <tag>"));
	assert.deepEqual([...out.subarray(-2)], [0xff, 0xd9]);
});

test("WebP metadata: simple VP8L becomes VP8X with XMP flag and valid RIFF size", async () => {
	// Minimal VP8L header for a 3x2 image (payload content is irrelevant here).
	const vp8l = new Uint8Array([0x2f, 0x02, 0x40, 0x00, 0x00, 0, 0, 0]);
	const riff = new Uint8Array(12 + 8 + vp8l.length);
	const v = new DataView(riff.buffer);
	riff.set(new TextEncoder().encode("RIFF"), 0);
	v.setUint32(4, riff.length - 8, true);
	riff.set(new TextEncoder().encode("WEBPVP8L"), 8);
	v.setUint32(16, vp8l.length, true);
	riff.set(vp8l, 20);

	const out = new Uint8Array(await (await addMetadata(new Blob([riff]), "image/webp", fields)).arrayBuffer());
	const ov = new DataView(out.buffer);
	const str = (o) => new TextDecoder().decode(out.subarray(o, o + 4));
	assert.equal(str(0), "RIFF");
	assert.equal(ov.getUint32(4, true), out.length - 8);
	assert.equal(str(12), "VP8X");
	assert.equal(out[20] & 0x04, 0x04, "XMP flag");
	assert.equal(1 + (out[24] | (out[25] << 8) | (out[26] << 16)), 3, "canvas width");
	assert.equal(1 + (out[27] | (out[28] << 8) | (out[29] << 16)), 2, "canvas height");
	assert.equal(str(30), "VP8L");
	const xmp = new TextDecoder().decode(out);
	assert.ok(xmp.includes("XMP ") && xmp.includes("A &quot;title&quot; &lt;tag&gt;"));
});

// ---------- capture delay countdown (no real waiting) ----------
import { countdown } from "../src/lib/delay.js";

function fakeClock() {
	const clock = { now: 0 };
	clock.sleep = async (ms) => {
		clock.now += ms;
	};
	return clock;
}

test("countdown: ticks 3, 2, 1 one second apart, then finishes", async () => {
	const clock = fakeClock();
	const ticks = [];
	const done = await countdown(3, { sleep: clock.sleep, onTick: (n) => ticks.push([n, clock.now]) });
	assert.equal(done, true);
	assert.deepEqual(ticks, [[3, 0], [2, 1000], [1, 2000]]);
	assert.equal(clock.now, 3000);
});

test("countdown: 5 and 10 second delays take exactly that long", async () => {
	for (const s of [5, 10]) {
		const clock = fakeClock();
		assert.equal(await countdown(s, { sleep: clock.sleep }), true);
		assert.equal(clock.now, s * 1000);
	}
});

test("countdown: zero seconds finishes immediately without ticking", async () => {
	const clock = fakeClock();
	const ticks = [];
	assert.equal(await countdown(0, { sleep: clock.sleep, onTick: (n) => ticks.push(n) }), true);
	assert.deepEqual(ticks, []);
	assert.equal(clock.now, 0);
});

test("countdown: cancelling stops within one step and reports false", async () => {
	const clock = fakeClock();
	const ticks = [];
	const done = await countdown(3, { sleep: clock.sleep, onTick: (n) => ticks.push(n), isCancelled: () => clock.now >= 1250 });
	assert.equal(done, false);
	assert.deepEqual(ticks, [3, 2]);
	assert.ok(clock.now <= 1300, `stopped at ${clock.now}ms`);
});

// ---------- annotation model ----------

import { stepNumbers, nextSeq, moveStep, resizeBox, fitTo, hitTest, placeCallout, contrast, translateAll, magnifySource } from "../src/result/annotations.js";

const steps = (...seqs) => seqs.map((seq, i) => ({ type: "step", id: `s${i}`, seq, at: { x: i * 50, y: 0 }, r: 10, color: "#ef4444" }));

test("steps: numbers follow seq, not position or drawing order; no gaps after delete", () => {
	const s = steps(1, 2, 3, 4, 5);
	assert.deepEqual([...stepNumbers(s).values()], [1, 2, 3, 4, 5]);
	const after = s.filter((x) => x.id !== "s2"); // delete step 3
	const n = stepNumbers(after);
	assert.deepEqual(["s0", "s1", "s3", "s4"].map((id) => n.get(id)), [1, 2, 3, 4]);
	// Restoring the snapshot (undo) brings the original numbers back.
	assert.equal(stepNumbers(structuredClone(s)).get("s2"), 3);
	// Other annotations don't count.
	assert.equal(stepNumbers([{ type: "rect", id: "r" }, ...steps(7)]).get("s0"), 1);
	assert.equal(nextSeq(after), 6, "new steps go after the highest, even with gaps in seq");
	assert.equal(nextSeq([]), 1);
});

test("steps: reorder swaps with the neighbour; ends are refused", () => {
	const s = steps(1, 2, 3);
	assert.equal(moveStep(s, "s0", -1), false);
	assert.equal(moveStep(s, "s2", 1), false);
	assert.equal(moveStep(s, "s0", 1), true);
	const n = stepNumbers(s);
	assert.deepEqual([n.get("s0"), n.get("s1"), n.get("s2")], [2, 1, 3]);
	assert.deepEqual(s.map((x) => x.at.x), [0, 50, 100], "positions untouched");
});

test("resize: corners keep the opposite corner; uniform kinds keep proportions", () => {
	const B = { x: 10, y: 10, w: 100, h: 50 };
	assert.deepEqual(resizeBox(B, "se", { x: 210, y: 110 }, false), { x: 10, y: 10, w: 200, h: 100 });
	assert.deepEqual(resizeBox(B, "nw", { x: 0, y: 0 }, false), { x: 0, y: 0, w: 110, h: 60 });
	const u = resizeBox(B, "se", { x: 310, y: 20 }, true);
	assert.equal(u.w / u.h, 2, "aspect kept");
	assert.equal(u.w, 300);
	const pen = { type: "pen", points: [{ x: 10, y: 10 }, { x: 110, y: 60 }], width: 4 };
	assert.deepEqual(fitTo(pen, B, { x: 0, y: 0, w: 50, h: 25 }).points, [{ x: 0, y: 0 }, { x: 50, y: 25 }]);
	const step = { type: "step", at: { x: 60, y: 35 }, r: 25 };
	const big = fitTo(step, { x: 35, y: 10, w: 50, h: 50 }, { x: 35, y: 10, w: 100, h: 100 });
	assert.equal(big.r, 50);
	assert.deepEqual(big.at, { x: 85, y: 60 });
});

test("hit test: topmost first; spotlights only when nothing else is there; outlines by their edge", () => {
	const objs = [
		{ type: "spotlight", id: "sp", rect: { x: 0, y: 0, w: 200, h: 200 }, shape: "rect", dim: 0.5 },
		{ type: "rect", id: "r", rect: { x: 50, y: 50, w: 100, h: 100 }, width: 4 },
		{ type: "highlight", id: "h1", rect: { x: 60, y: 60, w: 20, h: 20 } },
		{ type: "highlight", id: "h2", rect: { x: 70, y: 70, w: 20, h: 20 } },
	];
	assert.equal(hitTest(objs, { x: 75, y: 75 }, 3).id, "h2", "later one is on top");
	assert.equal(hitTest(objs, { x: 50, y: 100 }, 3).id, "r", "rectangle edge");
	assert.equal(hitTest(objs, { x: 120, y: 120 }, 3).id, "sp", "inside the outline falls through to the spotlight");
	assert.equal(hitTest(objs, { x: 300, y: 300 }, 3), null);
});

test("magnify: callout placed beside its source and inside the image; crop moves source too", () => {
	assert.deepEqual(placeCallout({ x: 10, y: 10, w: 40, h: 40 }, 2, 1000, 700, 20), { x: 70, y: 0, w: 80, h: 80 });
	// No room on the right: goes left.
	assert.deepEqual(placeCallout({ x: 900, y: 300, w: 40, h: 40 }, 2, 1000, 700, 20), { x: 800, y: 280, w: 80, h: 80 });
	const m = { type: "magnify", rect: { x: 100, y: 100, w: 80, h: 80 }, src: { x: 40, y: 40 }, zoom: 2 };
	assert.deepEqual(magnifySource(m), { x: 20, y: 20, w: 40, h: 40 });
	translateAll([m], -10, -20);
	assert.deepEqual([m.rect.x, m.rect.y, m.src.x, m.src.y], [90, 80, 30, 20]);
});

test("contrast picks a readable number colour", () => {
	assert.equal(contrast("#facc15"), "#000000");
	assert.equal(contrast("#ffffff"), "#000000");
	assert.equal(contrast("#ef4444"), "#ffffff");
	assert.equal(contrast("#3b82f6"), "#ffffff");
	assert.equal(contrast("#000000"), "#ffffff");
});
