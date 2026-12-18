// The annotation layer and the six newer tools, end to end in the real result
// viewer: numbered steps (with renumbering), spotlight, emoji, cursor/click,
// magnify, and the shared Select / move / resize / delete / undo / redo.
// Pixels are checked on screen and in what Copy and Save produce.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setup, teardown, openFixture, capture, waitForResult, size, pixel, closeTabs, near, hex } from "./harness.mjs";
import { open, intercept, sampleBlob } from "./viewer.mjs";

before(setup);
after(teardown);

const BG = hex("123456"); // short.html background; orange box at 100,100 200x150
const ORANGE = hex("ff8800");
const RED = hex("ef4444");
const BLUE = hex("3b82f6");
const GREEN = hex("22c55e");
const dimmed = (c, d) => c.map((v) => Math.round(v * (1 - d)));

/** Extra helpers on top of viewer.open(). */
async function openTools() {
	const t = await open();
	const { result } = t;
	const key = async (k, mods = []) => {
		for (const m of mods) await result.keyboard.down(m);
		await result.keyboard.press(k);
		for (const m of mods.reverse()) await result.keyboard.up(m);
	};
	const tool = (shape, opts) => t.annotate(shape, opts);
	const select = async (x, y) => {
		await tool("select");
		await t.click(x, y);
	};
	const label = () => result.$eval("#step-label", (e) => (e.closest("[hidden]") ? null : e.textContent));
	/** Drags a selection handle (CSS selector) to a point given in page CSS px. */
	const dragHandle = async (selector, to) => {
		const from = await result.$eval(selector, (el) => {
			const r = el.getBoundingClientRect();
			return [r.left + r.width / 2, r.top + r.height / 2];
		});
		await result.mouse.move(...from);
		await result.mouse.down();
		await result.mouse.move(...(await t.screen(...to)), { steps: 5 });
		await result.mouse.up();
	};
	/** The selection box in image pixels. */
	const selBox = (selector = ".sel") =>
		result.$eval(selector, (el) => {
			const o = document.getElementById("overlay").getBoundingClientRect();
			const v = document.getElementById("view");
			const r = el.getBoundingClientRect();
			const k = v.width / o.width;
			return { x: (r.left - o.left) * k, y: (r.top - o.top) * k, w: r.width * k, h: r.height * k };
		});
	const undo = () => key("z", ["Control"]);
	const redo = () => key("z", ["Control", "Shift"]);
	return { ...t, key, tool, select, label, dragHandle, selBox, undo, redo };
}

/** Pixels in a region (CSS px) matching a named colour test. */
const count = (result, s, [x, y, w, h], kind) =>
	result.evaluate(
		(x, y, w, h, kind) => {
			const tests = {
				yellow: (r, g, b) => r > 180 && g > 130 && b < 110,
				white: (r, g, b) => r > 200 && g > 200 && b > 200,
				notbg: (r, g, b) => Math.abs(r - 18) + Math.abs(g - 52) + Math.abs(b - 86) > 60,
			};
			const f = tests[kind];
			const d = document.getElementById("view").getContext("2d").getImageData(x, y, w, h).data;
			let n = 0;
			for (let i = 0; i < d.length; i += 4) if (f(d[i], d[i + 1], d[i + 2])) n++;
			return n;
		},
		Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s), kind,
	);

// ---------- numbered steps ----------

test("steps: numbered in order, renumber on delete, undo/redo restores the sequence", async () => {
	const t = await openTools();
	const { result, tool, click, select, label, key, px, undo, redo } = t;
	await tool("step", { color: "#ef4444", size: 24 });
	const at = [[400, 400], [480, 400], [560, 400], [640, 400], [720, 400]];
	for (const p of at) await click(...p);
	for (const [x, y] of at) assert.ok(near(await px(x + 9, y), RED, 12), `marker at ${x}`);

	for (let i = 0; i < at.length; i++) {
		await select(...at[i]);
		assert.equal(await label(), `Step ${i + 1} of 5`);
	}

	// Delete step 3: the ones after it move up, with no gap.
	await select(...at[2]);
	await key("Delete");
	assert.ok(near(await px(at[2][0] + 9, 400), BG), "step 3 removed");
	assert.equal(await label(), null, "nothing selected after delete");
	await select(...at[3]);
	assert.equal(await label(), "Step 3 of 4", "old step 4 is now 3");
	await select(...at[4]);
	assert.equal(await label(), "Step 4 of 4");

	// Undo brings the same marker back as step 3; the others return to 4 and 5.
	await undo();
	assert.ok(near(await px(at[2][0] + 9, 400), RED, 12), "undo restored the marker");
	await select(...at[2]);
	assert.equal(await label(), "Step 3 of 5");
	await select(...at[4]);
	assert.equal(await label(), "Step 5 of 5");

	await redo();
	assert.ok(near(await px(at[2][0] + 9, 400), BG), "redo deleted it again");
	await select(...at[3]);
	assert.equal(await label(), "Step 3 of 4");
	await undo();
	await closeTabs(result, t.page);
});

test("steps: reorder changes the number, moving doesn't; resize and recolour", async () => {
	const t = await openTools();
	const { result, tool, click, select, label, key, px, dragHandle, drag } = t;
	await tool("step", { color: "#ef4444", size: 24 });
	for (const x of [400, 480, 560]) await click(x, 400);

	// ] moves step 1 later; the button moves it back.
	await select(400, 400);
	await key("]");
	assert.equal(await label(), "Step 2 of 3");
	await select(480, 400);
	assert.equal(await label(), "Step 1 of 3", "the other marker took its place");
	await select(400, 400);
	await result.click("#step-earlier");
	assert.equal(await label(), "Step 1 of 3");
	assert.equal(await result.$eval("#step-earlier", (b) => b.disabled), true, "can't go before the first");

	// Dragging a marker somewhere else keeps its number.
	await drag([560, 400], [560, 300]);
	assert.ok(near(await px(569, 300), RED, 12), "moved");
	assert.ok(near(await px(569, 400), BG), "old spot is clear");
	await select(560, 300);
	assert.equal(await label(), "Step 3 of 3", "position doesn't change the sequence");

	// Recolour the selected marker, then make it bigger with a corner handle.
	await result.click('#colors [data-color="#3b82f6"]');
	assert.ok(near(await px(569, 300), BLUE, 12), "recoloured");
	assert.ok(near(await px(400 + 9, 400), RED, 12), "only the selected one");
	assert.ok(near(await px(560 + 19, 300), BG), "not yet this big");
	await dragHandle(".h-se", [600, 340]);
	// Corner resize keeps the opposite corner: centre (572.8, 312.8), radius ~27.
	assert.ok(near(await px(592, 313), BLUE, 12), "bigger: colour reaches further out");
	await closeTabs(result, t.page);
});

// ---------- spotlight ----------

test("spotlight: rectangle and ellipse dim everything else; dimming, move, resize, undo/redo", async () => {
	const t = await openTools();
	const { result, tool, drag, px, select, dragHandle, undo, redo } = t;
	await tool("spotlight");
	await drag([400, 150], [600, 350]);
	assert.ok(near(await px(500, 250), BG, 0), "inside is untouched");
	assert.ok(near(await px(50, 50), dimmed(BG, 0.55), 2), `outside is dimmed: ${await px(50, 50)}`);
	assert.ok(near(await px(200, 200), dimmed(ORANGE, 0.55), 2), "dims every colour the same way");

	// Stronger dimming on the selected spotlight.
	await select(500, 250);
	await result.click('#dims [data-dim="0.75"]');
	assert.ok(near(await px(50, 50), dimmed(BG, 0.75), 2), "75%");

	// Move it: the old area darkens, the new one is bright.
	await drag([500, 250], [500, 350]);
	assert.ok(near(await px(500, 420), BG, 0), "new spot bright");
	assert.ok(near(await px(500, 170), dimmed(BG, 0.75), 2), "old spot dimmed");

	// Resize from the bottom-right corner.
	await dragHandle(".h-se", [700, 480]);
	assert.ok(near(await px(680, 470), BG, 0), "grown to the new corner");

	await undo();
	assert.ok(near(await px(680, 470), dimmed(BG, 0.75), 2), "undo resize");
	await redo();
	assert.ok(near(await px(680, 470), BG, 0), "redo resize");

	// Ellipse: the corners of its box are outside it.
	await tool("spotlight");
	await result.click('#spot-shapes [data-spot="ellipse"]');
	await drag([720, 50], [920, 230]);
	assert.ok(near(await px(820, 140), BG, 0), "ellipse centre bright");
	assert.ok(near(await px(728, 58), dimmed(BG, 0.75), 2), "ellipse box corner dimmed");
	await closeTabs(result, t.page);
});

test("spotlight: same result at fit and actual size, and in the export", async () => {
	const t = await openTools();
	const { result, tool, drag, s } = t;
	await tool("spotlight");
	await drag([400, 150], [600, 350]);
	const points = [[500 * s, 250 * s], [50 * s, 50 * s], [599 * s, 349 * s]];
	const fit = await Promise.all(points.map(([x, y]) => pixel(result, x, y)));
	await result.click("#zoom");
	const actual = await Promise.all(points.map(([x, y]) => pixel(result, x, y)));
	assert.deepEqual(actual, fit, "zoom only changes the display");
	// Drawing at actual size lands in the same place as at fit.
	await tool("spotlight");
	await drag([700, 100], [800, 200]);
	assert.ok(near(await pixel(result, 750 * s, 150 * s), BG, 0), "spotlight drawn at actual size is where it was dragged");
	assert.ok(near(await pixel(result, 690 * s, 150 * s), dimmed(BG, 0.55), 2));
	await intercept(result);
	await result.click("#save");
	await result.waitForFunction(() => window.__saved.length === 1);
	const out = await sampleBlob(result, "save", points);
	out.px.forEach((p, i) => assert.ok(near(p, fit[i], 0), `export pixel ${i}`));
	await closeTabs(result, t.page);
});

// ---------- emoji ----------

const pickerInput = (result) => result.evaluateHandle(() => document.querySelector("emoji-picker")?.shadowRoot?.querySelector("input"));

test("emoji: bundled picker searches offline, keyboard picks, stamps are colour, movable and resizable", async () => {
	const t = await openTools();
	const { result, tool, click, s, select, dragHandle, key, undo } = t;
	const requests = [];
	result.on("request", (r) => requests.push(r.url()));

	await tool("emoji");
	await result.waitForFunction(() => document.querySelector("emoji-picker")?.shadowRoot?.querySelector("input") && !document.querySelector(".emoji-pop").hidden);
	const input = await pickerInput(result);
	await input.type("rocket");
	await result.waitForFunction(() => [...document.querySelector("emoji-picker").shadowRoot.querySelectorAll("[role=option]")].some((b) => b.textContent.includes("🚀")));
	// Keyboard: from the search box, arrow into the results and press Enter.
	await result.keyboard.press("ArrowDown");
	const first = await result.evaluate(() => {
		const root = document.querySelector("emoji-picker").shadowRoot;
		return root.getElementById(root.querySelector("input").getAttribute("aria-activedescendant")).textContent.trim();
	});
	assert.ok(first, "ArrowDown highlighted a result");
	await result.keyboard.press("Enter");
	await result.waitForFunction(() => document.querySelector(".emoji-pop").hidden);
	assert.equal(await result.$eval("#emoji-glyph", (e) => e.textContent), first, "keyboard picked the first result");
	assert.equal(await result.$eval("#annotate", (b) => b.classList.contains("active")), true, "typing in the picker didn't trigger shortcuts");

	// Search by keyword, click a result.
	await result.click("#emoji-pick");
	const input2 = await pickerInput(result);
	await input2.click({ clickCount: 3 });
	await input2.type("grinning");
	await result.waitForFunction(() => [...document.querySelector("emoji-picker").shadowRoot.querySelectorAll("[role=option]")].some((b) => b.textContent.includes("😀")));
	const btn = await result.evaluateHandle(() => [...document.querySelector("emoji-picker").shadowRoot.querySelectorAll("[role=option]")].find((b) => b.textContent.includes("😀")));
	await btn.click();
	await result.waitForFunction(() => document.querySelector(".emoji-pop").hidden);

	await click(500, 300);
	const yellow = "yellow";
	const n = await count(result, s, [460, 260, 80, 80], yellow);
	assert.ok(n > 200, `colour emoji drawn: ${n} yellow pixels`);

	// Move it, then make it bigger.
	await select(500, 300);
	await t.drag([500, 300], [650, 380]);
	assert.ok((await count(result, s, [460, 260, 80, 80], yellow)) === 0, "moved away");
	assert.ok((await count(result, s, [610, 340, 80, 80], yellow)) > 200, "moved here");
	const before = await count(result, s, [560, 290, 200, 200], yellow);
	await dragHandle(".h-se", [720, 450]);
	const after = await count(result, s, [560, 290, 200, 200], yellow);
	assert.ok(after > before * 1.5, `resized: ${before} → ${after}`);

	// Delete and restore.
	await key("Delete");
	assert.equal(await count(result, s, [560, 290, 200, 200], yellow), 0, "deleted");
	await undo();
	assert.ok((await count(result, s, [560, 290, 200, 200], yellow)) > 200, "restored");

	assert.deepEqual(requests.filter((u) => !/^(chrome-extension|blob|data):/.test(u)), [], "picker made no network requests");
	await closeTabs(result, t.page);
});

test("emoji: sequences, skin tones and flags render and export like the screen", async () => {
	const t = await openTools();
	const { result, tool, click, s } = t;
	await tool("emoji");
	await result.waitForFunction(() => document.querySelector("emoji-picker"));
	const choose = (char) =>
		result.evaluate((c) => document.querySelector("emoji-picker").dispatchEvent(new CustomEvent("emoji-click", { detail: { unicode: c, emoji: {} } })), char);
	const samples = [["👩‍💻", 150], ["👍🏽", 300], ["❤️", 450], ["🇨🇦", 600], ["🫠", 750]];
	for (const [char, x] of samples) {
		await choose(char);
		await click(x, 350);
	}
	for (const [char, x] of samples) {
		const n = await count(result, s, [x - 35, 315, 70, 70], "notbg");
		assert.ok(n > 150, `${char} drew ${n} pixels`);
	}
	await intercept(result);
	await result.click("#copy");
	await result.waitForFunction(() => window.__clip);
	const points = samples.map(([, x]) => [x * s, 350 * s]);
	const shown = await Promise.all(points.map(([x, y]) => pixel(result, x, y)));
	const clip = await sampleBlob(result, "clip", points);
	clip.px.forEach((p, i) => assert.ok(near(p, shown[i], 0), `clipboard matches the screen for ${samples[i][0]}`));
	await closeTabs(result, t.page);
});

// ---------- cursor & click ----------

test("pointer: cursor and click markers on dark and light areas; move and resize", async () => {
	const t = await openTools();
	const { result, tool, click, px, s, select, drag, dragHandle } = t;
	// Inside the arrow body, 2 and 8 units from the tip (the pointer is 18 units tall).
	const body = (x, y, size = 26) => [x + (2 * size) / 18, y + (8 * size) / 18];
	const isBlack = (p) => near(p, [0, 0, 0], 30);

	await tool("pointer", { color: "#000000", size: 24 });
	await click(500, 300); // on the dark background
	await click(150, 150); // on the orange box
	assert.ok(isBlack(await px(...body(500, 300))), `cursor body on dark: ${await px(...body(500, 300))}`);
	assert.ok(isBlack(await px(...body(150, 150))), "cursor body on light");
	const white = await count(result, s, [495, 295, 25, 35], "white");
	assert.ok(white > 10, `white outline keeps a black cursor visible on dark: ${white}`);

	// Click marker: a ring around the tip.
	await result.click('#variants [data-variant="click"]');
	await result.click('#colors [data-color="#ef4444"]');
	await click(700, 300);
	const ring = await px(700 - 0.42 * 26, 300);
	assert.ok(!near(ring, BG, 20), `ring drawn left of the tip: ${ring}`);
	assert.ok(near(await px(...body(700, 300)), RED, 30), "red cursor");

	// Select the first cursor by its body and move it.
	await select(...body(500, 300));
	await drag(body(500, 300), body(500, 400));
	assert.ok(isBlack(await px(...body(500, 400))), "moved");
	assert.ok(!isBlack(await px(...body(500, 300))), "old spot clear");
	// Bigger: the body now reaches further down.
	assert.ok(!isBlack(await px(500 + 4, 400 + 40)), "not yet this big");
	await dragHandle(".h-se", [540, 470]);
	assert.ok(isBlack(await px(500 + 4, 400 + 40)), "resized");
	await closeTabs(result, t.page);
});

// ---------- magnify ----------

test("magnify: sharp 2× copy of the source from the full-resolution image", async () => {
	const t = await openTools();
	const { result, tool, drag, selBox, s } = t;
	await tool("magnify", { color: "#ffffff", width: 4 });
	await drag([90, 90], [130, 130]); // the box's top-left corner
	// Select the callout: it sits to the right of the source.
	await tool("select");
	const src = { x: 90 * s, y: 90 * s, w: 40 * s, h: 40 * s };
	const guess = [(130 + 20 + 40) * s, 110 * s];
	await result.mouse.click(...(await t.screen(guess[0] / s, guess[1] / s)));
	const box = await selBox();
	assert.ok(Math.abs(box.w - 80 * s) <= 2 * s && Math.abs(box.h - 80 * s) <= 2 * s, `2× size: ${box.w}x${box.h}`);
	const srcBox = await selBox(".sel-src");
	assert.ok(Math.abs(srcBox.x - src.x) <= 2 * s && Math.abs(srcBox.w - src.w) <= 2 * s, "source outline where it was drawn");

	// The callout shows background top-left, orange bottom-right, with a hard edge:
	// whole-number zoom copies pixels exactly instead of blurring them.
	const edgeX = box.x + (100 * s - srcBox.x) * 2;
	const yMid = box.y + box.h * 0.75;
	assert.ok(near(await pixel(result, edgeX - 3, yMid), BG, 0), `left of the edge: ${await pixel(result, edgeX - 3, yMid)}`);
	assert.ok(near(await pixel(result, edgeX + 3, yMid), ORANGE, 0), `right of the edge: ${await pixel(result, edgeX + 3, yMid)}`);
	assert.ok(near(await pixel(result, box.x + box.w * 0.15, box.y + box.h * 0.15), BG, 0), "top-left of the callout is background");
	await closeTabs(result, t.page);
});

test("magnify: zoom, move source and callout, resize, overlap, redaction, undo/redo, export", async () => {
	const t = await openTools();
	const { result, tool, drag, selBox, dragHandle, s, undo, redo } = t;
	await tool("magnify", { color: "#ffffff", width: 4 });
	await drag([90, 90], [130, 130]);
	await tool("select");
	await t.click(190, 110);
	let box = await selBox();
	const q = (fx, fy) => pixel(result, box.x + box.w * fx, box.y + box.h * fy);

	// 4×: the callout keeps its size and shows half the area (110 ± 10: all orange).
	await result.click('#zooms [data-zoom="4"]');
	assert.ok(near(await q(0.15, 0.15), ORANGE, 0), "4× shows only the middle of the source");
	await undo();
	assert.ok(near(await q(0.15, 0.15), BG, 0), "undo zoom");
	await redo();
	assert.ok(near(await q(0.15, 0.15), ORANGE, 0), "redo zoom");
	await undo();

	// Move the source onto plain background: the callout follows.
	await dragHandle(".sel-src", [110, 400]);
	assert.ok(near(await q(0.75, 0.75), BG, 0), "callout shows the new source area");
	await undo();
	assert.ok(near(await q(0.75, 0.75), ORANGE, 0), "undo source move");

	// Move the callout itself; the source stays put.
	await drag([box.x / s + 40, box.y / s + 40], [500, 350]);
	box = await selBox();
	assert.ok(box.x > 400 * s, "callout moved");
	assert.ok(near(await q(0.75, 0.75), ORANGE, 0), "still magnifying the same source");

	// Resize: a bigger callout at the same zoom shows more of the picture.
	await dragHandle(".h-se", [(box.x + box.w) / s + 40, (box.y + box.h) / s + 40]);
	const bigger = await selBox();
	assert.ok(bigger.w > box.w + 30 * s, "resized");

	// An annotation over the source isn't copied into the callout (no loops, no doubles).
	await tool("rect", { color: "#22c55e", width: 8 });
	await drag([95, 95], [125, 125]);
	box = await (async () => {
		await tool("select");
		await t.click(bigger.x / s + 10, bigger.y / s + 10);
		return selBox();
	})();
	assert.equal(await t.extent(GREEN, [box.x / s, box.y / s, box.w / s, box.h / s]).then((e) => e.n), 0, "no annotation inside the callout");

	// Redact the source area: the callout can't show what's underneath.
	await result.click("#annot-done");
	await result.click("#redact");
	await drag([85, 85], [135, 135]);
	await result.keyboard.press("Enter");
	box = { ...bigger };
	assert.ok(near(await pixel(result, box.x + box.w * 0.5, box.y + box.h * 0.5), [0, 0, 0], 0), "callout shows the redaction, not the hidden pixels");

	// Export matches the screen exactly.
	await intercept(result);
	const points = [[box.x + box.w * 0.5, box.y + box.h * 0.5], [box.x + 2, box.y + box.h / 2], [110 * s, 110 * s], [5, 5]];
	const shown = await Promise.all(points.map(([x, y]) => pixel(result, x, y)));
	await result.click("#save");
	await result.waitForFunction(() => window.__saved.length === 1);
	const out = await sampleBlob(result, "save", points);
	out.px.forEach((p, i) => assert.ok(near(p, shown[i], 0), `export pixel ${i}: ${p} vs ${shown[i]}`));
	await closeTabs(result, t.page);
});

// ---------- shared editing ----------

test("select: existing tools move, resize, nudge, edit text and delete the same way", async () => {
	const t = await openTools();
	const { result, tool, drag, px, select, dragHandle, key, click, extent, undo } = t;

	await tool("rect", { color: "#22c55e", width: 8 });
	await drag([400, 150], [500, 250]);
	await select(400, 200); // on its edge
	await drag([400, 200], [450, 300]);
	assert.ok(near(await px(450, 300), GREEN), "rectangle moved");
	assert.ok(near(await px(400, 200), BG), "old place clear");
	await dragHandle(".h-se", [650, 420]);
	assert.ok(near(await px(650, 400), GREEN), "rectangle resized");

	// Arrow: drag an end to a new spot.
	await tool("arrow", { color: "#ef4444", width: 4 });
	await drag([100, 420], [300, 420]);
	await select(200, 420);
	await dragHandle(".h-p1", [300, 480]);
	assert.ok(near(await px(200, 450), RED, 30), "arrow end moved");

	// Nudge with the arrow keys (Shift = 10 px).
	await key("ArrowRight", ["Shift"]);
	assert.ok(near(await px(210, 450), RED, 30), "nudged right");
	await undo();

	// Double-click text to edit it.
	await tool("text", { color: "#facc15", size: 36 });
	await click(680, 150);
	await result.keyboard.type("Before");
	await result.keyboard.press("Enter");
	const was = (await extent(hex("facc15"), [670, 140, 300, 60])).w;
	await tool("select");
	const [x, y] = await t.screen(700, 165);
	await result.mouse.click(x, y, { clickCount: 2 });
	await result.waitForSelector(".text-input");
	await result.keyboard.type("A much longer label");
	await result.keyboard.press("Enter");
	const now = (await extent(hex("facc15"), [670, 140, 310, 60])).w;
	assert.ok(now > was * 1.5, `text edited: ${was} → ${now}`);

	// Delete with the toolbar button.
	await select(700, 165);
	await result.click("#delete-sel");
	assert.equal((await extent(hex("facc15"), [670, 140, 310, 60])).n, 0, "deleted");
	await closeTabs(result, t.page);
});

test("undo/redo: button, Ctrl+Shift+Z and Ctrl+Y; a new edit clears redo", async () => {
	const t = await openTools();
	const { result, tool, drag, px, key } = t;
	await tool("rect", { color: "#ef4444", width: 8 });
	await drag([400, 150], [500, 250]);
	await result.click("#undo");
	assert.ok(near(await px(400, 200), BG));
	assert.equal(await result.$eval("#redo", (b) => b.disabled), false);
	await result.click("#redo");
	assert.ok(near(await px(400, 200), RED), "redo button");
	await key("z", ["Control"]);
	await key("y", ["Control"]);
	assert.ok(near(await px(400, 200), RED), "Ctrl+Y");
	await key("z", ["Control"]);
	await drag([600, 150], [700, 250]);
	assert.equal(await result.$eval("#redo", (b) => b.disabled), true, "new edit clears redo");
	await closeTabs(result, t.page);
});

test("everything together: export and clipboard match the screen exactly", async () => {
	const t = await openTools();
	const { result, tool, drag, click, s } = t;
	await tool("spotlight");
	await drag([80, 80], [320, 270]);
	await tool("step", { color: "#ef4444" });
	await click(100, 100);
	await click(300, 250);
	await tool("magnify", { color: "#ffffff" });
	await drag([280, 230], [320, 270]);
	await tool("pointer", { color: "#000000" });
	await click(200, 180);
	await tool("emoji");
	await result.waitForFunction(() => document.querySelector("emoji-picker"));
	await result.evaluate(() => document.querySelector("emoji-picker").dispatchEvent(new CustomEvent("emoji-click", { detail: { unicode: "⭐", emoji: {} } })));
	await click(600, 350);
	await tool("arrow", { color: "#3b82f6", width: 8 });
	await drag([500, 380], [580, 440]);
	await intercept(result);

	const { w, h } = await size(result);
	const points = [];
	for (let i = 0; i < 40; i++) points.push([Math.floor(((i * 97) % 100) / 100 * w), Math.floor(((i * 61) % 100) / 100 * h)]);
	points.push([100 * s, 100 * s], [600 * s, 350 * s], [540 * s, 410 * s], [200 * s + 3, 180 * s + 8]);
	const shown = await Promise.all(points.map(([x, y]) => pixel(result, x, y)));

	await result.click("#copy");
	await result.waitForFunction(() => window.__clip);
	const clip = await sampleBlob(result, "clip", points);
	clip.px.forEach((p, i) => assert.ok(near(p, shown[i], 0), `clipboard pixel ${i}: ${p} vs ${shown[i]}`));
	for (const fmt of ["png", "jpeg", "webp"]) {
		await result.select("#format", fmt);
		await result.click("#save");
		await result.waitForFunction((n) => window.__saved.length === n, {}, ["png", "jpeg", "webp"].indexOf(fmt) + 1);
		const out = await sampleBlob(result, "save", points);
		assert.deepEqual([out.w, out.h], [w, h]);
		if (fmt === "png") out.px.forEach((p, i) => assert.ok(near(p, shown[i], 0), `png pixel ${i}: ${p} vs ${shown[i]}`));
		else {
			// Lossy formats: some error near sharp edges, but no missing or misplaced annotations.
			const err = out.px.reduce((sum, p, i) => sum + p.reduce((a, v, c) => a + Math.abs(v - shown[i][c]), 0) / 3, 0) / points.length;
			assert.ok(err < 10, `${fmt} mean error ${err.toFixed(1)}`);
		}
	}
	await closeTabs(result, t.page);
});

test("large full-page capture: dragging an annotation stays responsive", async () => {
	const { tabId, page } = await openFixture("long.html");
	assert.deepEqual(await capture(tabId, "full"), { ok: true });
	const result = await waitForResult();
	const { h } = await size(result);
	assert.ok(h > 5000, `tall capture: ${h}px`);
	await result.click("#annotate");
	await result.click('#shapes [data-shape="rect"]');
	await result.click('#colors [data-color="#ef4444"]');
	const o = await result.$eval("#overlay", (el) => {
		const r = el.getBoundingClientRect();
		return { x: r.left, y: r.top };
	});
	await result.mouse.move(o.x + 100, o.y + 100);
	await result.mouse.down();
	await result.mouse.move(o.x + 300, o.y + 200, { steps: 5 });
	await result.mouse.up();
	await result.click('#shapes [data-shape="select"]');
	await result.mouse.move(o.x + 100, o.y + 150);
	await result.mouse.down();
	const t0 = Date.now();
	await result.mouse.move(o.x + 400, o.y + 300, { steps: 60 });
	const ms = Date.now() - t0;
	await result.mouse.up();
	assert.ok(ms < 4000, `60 drag steps took ${ms} ms`);
	// The drag preview covers only the visible area, not the whole tall image.
	const pv = await result.$eval("#preview", (c) => c.height);
	assert.ok(pv < h / 2, `preview canvas ${pv}px tall for a ${h}px image`);
	await closeTabs(result, page);
});

test("no new permissions", async () => {
	const { readFile } = await import("node:fs/promises");
	const m = JSON.parse(await readFile(new URL("../src/manifest.json", import.meta.url), "utf8"));
	assert.deepEqual(m.permissions, ["activeTab", "scripting", "storage"]);
	assert.equal(m.host_permissions, undefined);
	assert.equal(m.optional_permissions, undefined);
});
