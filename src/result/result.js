import { getCapture } from "../lib/store.js";
import { getSettings, FORMATS } from "../lib/settings.js";
import { buildFilename, tokenValues } from "../lib/filename.js";
import { addMetadata, metadataFields } from "../lib/metadata.js";
import * as A from "./annotations.js";
import { openPicker, close as closePicker, isOpen as pickerOpen } from "./emoji.js";

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const view = $("view");
const overlay = $("overlay");
const toastEl = $("toast");

const MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
const EXT = { png: "png", jpeg: "jpg", webp: "webp" };

let settings;
let capture; // record from IndexedDB
// Each part has two layers:
//   ops      crop and redact, applied in order to the captured image ("base")
//   objects  annotations drawn on top of the base, editable until export
// plus its own undo / redo history (snapshots of both lists).
let parts = []; // [{ source: ImageBitmap, ops, objects, undo, redo, base, baseKey }]
let active = 0;
let tool = null; // null | { kind: "crop"|"redact", rects: [] } | { kind: "annotate" }
let format = "png";

// ---------- loading ----------

async function init() {
	settings = await getSettings();
	format = settings.format;
	$("format").value = format;

	const id = new URLSearchParams(location.search).get("id");
	capture = id ? await getCapture(id).catch(() => null) : null;
	if (!capture?.parts?.length) {
		$("frame").hidden = true;
		$("empty").hidden = false;
		$("empty").textContent = "This capture is no longer available. Captures are kept only while their tab is open.";
		for (const b of document.querySelectorAll(".bar button, .bar select")) b.disabled = true;
		return;
	}

	parts = await Promise.all(
		capture.parts.map(async (blob) => ({ source: await createImageBitmap(blob), ops: [], objects: [], undo: [], redo: [], base: null, baseKey: "" })),
	);
	const v = tokenValues({ url: capture.url, title: capture.title, mode: capture.mode });
	document.title = `FRAME · ${v.domain || "capture"}`;

	if (parts.length > 1) {
		const nav = $("parts");
		nav.hidden = false;
		parts.forEach((_, i) => {
			const b = document.createElement("button");
			b.className = "btn";
			b.type = "button";
			b.textContent = `PART ${i + 1}`;
			b.addEventListener("click", () => selectPart(i));
			nav.appendChild(b);
		});
		$("save-all").hidden = false;
	}
	if (capture.notices?.length) {
		$("notice").hidden = false;
		$("notice").textContent = capture.notices.join(" ");
	}

	// Fit large captures to the window; small ones show at their real size.
	stage.classList.add("fit");
	selectPart(0);
}

function selectPart(i) {
	cancelTool();
	active = i;
	[...$("parts").children].forEach((b, j) => b.classList.toggle("active", j === i));
	render();
}

// ---------- rendering ----------

const objs = () => parts[active].objects;

/** The part's image with crop and redact applied. Rebuilt only when those change. */
function baseOf(part) {
	const key = JSON.stringify(part.ops);
	if (part.base && part.baseKey === key) return part.base;
	let c = document.createElement("canvas");
	c.width = part.source.width;
	c.height = part.source.height;
	c.getContext("2d").drawImage(part.source, 0, 0);
	for (const op of part.ops) c = applyOp(c, op);
	part.base = c;
	part.baseKey = key;
	return c;
}

/** Draws a part (base + annotations) at full resolution into `target`. */
function compose(part, target, { baseOnly = false, skip } = {}) {
	const base = baseOf(part);
	if (target.width !== base.width || target.height !== base.height) {
		target.width = base.width;
		target.height = base.height;
	}
	const g = target.getContext("2d");
	g.clearRect(0, 0, target.width, target.height);
	g.drawImage(base, 0, 0);
	if (!baseOnly) A.drawObjects(g, part.objects, base, { skip });
	return target;
}

function render({ baseOnly = false } = {}) {
	const part = parts[active];
	compose(part, view, { baseOnly, skip: textBox?.editId ? new Set([textBox.editId]) : undefined });
	applyZoom();
	updateUndo();
	updateSelection();

	const v = tokenValues({ url: capture.url, title: capture.title, mode: capture.mode });
	$("info").textContent = [v.domain, `${view.width} × ${view.height}`, parts.length > 1 ? `part ${active + 1}/${parts.length}` : ""]
		.filter(Boolean)
		.join("  ·  ");
}

function applyOp(c, op) {
	if (op.kind === "crop") {
		const { x, y, w, h } = op.rect;
		const out = document.createElement("canvas");
		out.width = w;
		out.height = h;
		out.getContext("2d").drawImage(c, x, y, w, h, 0, 0, w, h);
		return out;
	}
	if (op.kind === "redact") {
		const g = c.getContext("2d");
		for (const r of op.rects) {
			if (op.style === "pixelate") pixelate(c, g, r);
			else {
				g.fillStyle = "#000000";
				g.fillRect(r.x, r.y, r.w, r.h);
			}
		}
	}
	return c;
}

// Strong pixelation: big blocks, each block is the average colour of its area.
// Solid is the safer choice for text; this is for when context should stay visible.
function pixelate(c, g, r) {
	const block = Math.max(14, Math.round(Math.min(r.w, r.h) / 4));
	const cols = Math.max(1, Math.ceil(r.w / block));
	const rows = Math.max(1, Math.ceil(r.h / block));
	const small = document.createElement("canvas");
	small.width = cols;
	small.height = rows;
	const sg = small.getContext("2d");
	sg.imageSmoothingEnabled = true;
	sg.imageSmoothingQuality = "high";
	sg.drawImage(c, r.x, r.y, r.w, r.h, 0, 0, cols, rows);
	g.save();
	g.imageSmoothingEnabled = false;
	g.drawImage(small, 0, 0, cols, rows, r.x, r.y, r.w, r.h);
	g.restore();
}

// ---------- undo / redo ----------

const snap = (part) => ({ ops: structuredClone(part.ops), objects: structuredClone(part.objects) });

/** Call before changing a part: saves how it was, and clears Redo. */
function record(part = parts[active], before = snap(part)) {
	part.undo.push(before);
	if (part.undo.length > 300) part.undo.shift();
	part.redo.length = 0;
	updateUndo();
}

function updateUndo() {
	const part = parts[active];
	$("undo").disabled = !part?.undo.length;
	$("redo").disabled = !part?.redo.length;
}

function step(from, to) {
	const part = parts[active];
	if (!part?.[from].length) return;
	part[to].push(snap(part));
	Object.assign(part, part[from].pop());
	if (selected && !objs().some((o) => o.id === selected)) selected = null;
	render();
	updateControls();
}

function undo() {
	if (tool?.kind === "annotate") {
		// Undo stays in Annotate: first drop an unfinished text box, then the last edit.
		if (textBox) return removeTextBox();
		if (drag || stroke) return;
	} else if (tool) return cancelTool();
	step("undo", "redo");
}

function redo() {
	if (tool?.kind === "annotate") {
		if (textBox || drag || stroke) return;
	} else if (tool) return cancelTool();
	step("redo", "undo");
}

$("undo").addEventListener("click", undo);
$("redo").addEventListener("click", redo);

// ---------- zoom ----------

let actualSize = false;

function applyZoom() {
	const fit = !actualSize;
	stage.classList.toggle("fit", fit);
	// One image pixel per screen pixel (matters on HiDPI screens); "fit" also caps it to the window.
	view.style.width = `${view.width / devicePixelRatio}px`;
	$("zoom").querySelector("span").textContent = fit ? "100%" : "Fit";
}

$("zoom").addEventListener("click", () => {
	actualSize = !actualSize;
	applyZoom();
	if (textBox) styleTextBox();
});

// ---------- crop & redact ----------

function startTool(kind) {
	if (!parts.length) return;
	if (tool?.kind === kind) return cancelTool();
	cancelTool();
	tool = { kind, rects: [] };
	document.body.classList.add("editing");
	$("editbar").hidden = false;
	const annotating = kind === "annotate";
	document.body.classList.toggle("annotating", annotating);
	$("annot").hidden = !annotating;
	$("annot-done").hidden = !annotating;
	$("edit-hint").hidden = annotating;
	$("edit-cancel").hidden = annotating;
	$("edit-apply").hidden = annotating;
	$("redact-style").hidden = kind !== "redact";
	$(kind).classList.add("active");
	if (annotating) return selectShape(annot.shape);
	$("edit-hint").textContent = kind === "crop" ? "Drag to choose the area to keep." : "Drag over anything you want hidden. Add as many boxes as you need.";
	updateApply();
}

function cancelTool() {
	if (!tool) return;
	if (tool.kind === "annotate") {
		commitText();
		closePicker();
		stroke = null;
		drag = null;
		selected = null;
		clearPreview();
		document.body.classList.remove("annotating", "shape-text", "shape-select");
	}
	$(tool.kind).classList.remove("active");
	tool = null;
	overlay.replaceChildren();
	document.body.classList.remove("editing");
	$("editbar").hidden = true;
}

function applyTool() {
	if (tool?.kind === "annotate") return commitText(); // annotations apply as they're drawn
	if (!tool || !tool.rects.length) return;
	const part = parts[active];
	record(part);
	if (tool.kind === "crop") {
		const r = tool.rects[0];
		part.ops.push({ kind: "crop", rect: r });
		A.translateAll(part.objects, -r.x, -r.y); // annotations stay on the same spot in the picture
	} else part.ops.push({ kind: "redact", style: redactStyle(), rects: tool.rects.slice() });
	cancelTool();
	render();
}

const redactStyle = () => document.querySelector('input[name="rstyle"]:checked').value;

function updateApply() {
	$("edit-apply").disabled = !tool?.rects.length;
}

// Overlay coordinates are in image pixels; boxes are positioned in percentages
// so they stay put when the window (and the fitted image) resizes.
function toImage(e) {
	const b = overlay.getBoundingClientRect();
	const x = ((e.clientX - b.left) / b.width) * view.width;
	const y = ((e.clientY - b.top) / b.height) * view.height;
	return { x: Math.min(view.width, Math.max(0, x)), y: Math.min(view.height, Math.max(0, y)) };
}

function placeBox(el, r) {
	Object.assign(el.style, {
		left: `${(r.x / view.width) * 100}%`,
		top: `${(r.y / view.height) * 100}%`,
		width: `${(r.w / view.width) * 100}%`,
		height: `${(r.h / view.height) * 100}%`,
	});
}

let drawing = null;

overlay.addEventListener("pointerdown", (e) => {
	if (tool?.kind === "annotate") return annotDown(e);
	if (!tool || e.button !== 0 || e.target.classList.contains("x")) return;
	e.preventDefault();
	overlay.setPointerCapture(e.pointerId);
	const start = toImage(e);
	const el = document.createElement("div");
	el.className = `r ${tool.kind === "crop" ? "crop-box" : "redact-box"}`;
	if (tool.kind === "redact" && redactStyle() === "pixelate") el.classList.add("pixelate");
	const dims = document.createElement("span");
	dims.className = "dims";
	el.appendChild(dims);
	if (tool.kind === "crop") {
		overlay.replaceChildren();
		tool.rects = [];
	}
	overlay.appendChild(el);
	drawing = { start, el, dims, rect: { x: start.x, y: start.y, w: 0, h: 0 } };
	updateApply();
});

overlay.addEventListener("pointermove", (e) => {
	if (tool?.kind === "annotate") return annotMove(e);
	if (!drawing) return;
	const p = toImage(e);
	const s = drawing.start;
	const r = {
		x: Math.round(Math.min(s.x, p.x)),
		y: Math.round(Math.min(s.y, p.y)),
		w: Math.round(Math.abs(p.x - s.x)),
		h: Math.round(Math.abs(p.y - s.y)),
	};
	drawing.rect = r;
	placeBox(drawing.el, r);
	drawing.dims.textContent = `${r.w} × ${r.h}`;
});

overlay.addEventListener("pointerup", () => {
	if (tool?.kind === "annotate") return annotUp();
	if (!drawing) return;
	const { el, dims, rect } = drawing;
	drawing = null;
	if (rect.w < 3 || rect.h < 3) {
		el.remove();
		updateApply();
		return;
	}
	if (tool.kind === "crop") tool.rects = [rect];
	else {
		dims.remove();
		tool.rects.push(rect);
		const x = document.createElement("button");
		x.className = "x";
		x.type = "button";
		x.title = "Remove";
		x.textContent = "×";
		x.addEventListener("click", (ev) => {
			ev.stopPropagation();
			tool.rects = tool.rects.filter((r) => r !== rect);
			el.remove();
			updateApply();
		});
		el.appendChild(x);
	}
	updateApply();
});

document.querySelectorAll('input[name="rstyle"]').forEach((i) =>
	i.addEventListener("change", () => {
		for (const el of overlay.querySelectorAll(".redact-box")) el.classList.toggle("pixelate", redactStyle() === "pixelate");
	}),
);

$("crop").addEventListener("click", () => startTool("crop"));
$("redact").addEventListener("click", () => startTool("redact"));
$("annotate").addEventListener("click", () => startTool("annotate"));
$("annot-done").addEventListener("click", cancelTool);
$("edit-cancel").addEventListener("click", cancelTool);
$("edit-apply").addEventListener("click", applyTool);

// ---------- annotate ----------
// Annotations are objects (see annotations.js) kept per part until export. The
// Select tool picks one to move, resize, restyle or delete; every change is one
// undo step. Crop and redact work on the image underneath, so annotations always
// sit on top of redactions, and a crop moves them with the picture.

const annot = {
	shape: "arrow",
	color: "#ef4444",
	width: 4, // screen px at 100%
	size: 24, // S/M/L preset (16/24/36); each tool scales it
	variant: "cursor",
	spot: "rect",
	dim: 0.55,
	zoom: 2,
	connector: true,
	emoji: null,
};
const preview = $("preview");
let stroke = null; // new annotation being drawn
let drag = null; // { kind: "move"|"resize"|"end"|"src", id, start, orig, B, handle, before, moved }
let selected = null; // id of the selected annotation (Select tool)
let textBox = null; // { input, at, size, color, editId } while text is being typed

// Sizes are picked in screen pixels and stored in image pixels, so a "medium"
// line looks the same on a HiDPI capture as on a normal one.
const px = (cssPx) => Math.max(1, Math.round(cssPx * devicePixelRatio));
const nearest = (v, list) => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
/** Click tolerance: 6 screen pixels, in image pixels. */
const tol = () => (6 * view.width) / overlay.getBoundingClientRect().width;

// How each tool turns the S/M/L preset (screen px) into its own size, in image px.
const SIZE_FACTOR = { text: 1, step: 0.6 /* radius */, emoji: 2, pointer: 1.1 };
const sizeFor = (type, preset = annot.size) => px(preset * SIZE_FACTOR[type]);
const sizeOf = (o) => (o.type === "step" ? o.r : o.size);
const presetFor = (o) => nearest(sizeOf(o) / devicePixelRatio / SIZE_FACTOR[o.type], [16, 24, 36]);

// Which options each tool (or selected annotation) shows.
const CONTROLS = {
	select: [],
	arrow: ["colors", "widths"],
	rect: ["colors", "widths"],
	pen: ["colors", "widths"],
	text: ["colors", "sizes"],
	highlight: ["colors"],
	step: ["colors", "sizes"],
	spotlight: ["spot-shapes", "dims"],
	magnify: ["zooms", "colors", "widths", "connector-wrap"],
	emoji: ["emoji-pick", "sizes"],
	pointer: ["variants", "colors", "sizes"],
};
const OPTION_IDS = ["colors", "widths", "sizes", "emoji-pick", "variants", "spot-shapes", "dims", "zooms", "connector-wrap", "step-order", "delete-sel", "annot-hint"];
const HINTS = {
	select: "Click an annotation to select it. Double-click text to edit it.",
	step: "Click to add the next step.",
	spotlight: "Drag over the area to keep bright.",
	magnify: "Drag over the area to magnify.",
	pointer: "Click where the pointer goes.",
};

const selObj = () => (selected && tool?.kind === "annotate" ? objs().find((o) => o.id === selected) : null) ?? null;

function selectShape(shape) {
	commitText();
	if (shape !== "emoji") closePicker();
	if (shape !== "select") selected = null;
	annot.shape = shape;
	document.body.classList.toggle("shape-text", shape === "text");
	document.body.classList.toggle("shape-select", shape === "select");
	for (const b of $("shapes").children) b.setAttribute("aria-pressed", String(b.dataset.shape === shape));
	updateControls();
	updateSelection();
	if (shape === "emoji" && !annot.emoji) openPicker($("emoji-pick"), pickEmoji);
}

function updateControls() {
	const o = selObj();
	const kind = annot.shape === "select" ? o?.type : annot.shape;
	const show = new Set(kind ? CONTROLS[kind] : []);
	if (o) {
		show.add("delete-sel");
		if (o.type === "step") show.add("step-order");
	}
	let hint = !o ? HINTS[annot.shape] : "";
	if (annot.shape === "emoji") hint = annot.emoji ? "Click to place it." : "Choose an emoji, then click to place it.";
	if (hint) show.add("annot-hint");
	$("annot-hint").textContent = hint || "";
	for (const id of OPTION_IDS) $(id).hidden = !show.has(id);
	$("sizes").setAttribute("aria-label", kind === "text" ? "Text size" : "Size");
	syncControls();
}

function syncControls() {
	const pressed = (group, attr, value) => {
		for (const b of $(group).querySelectorAll(`[data-${attr}]`)) b.setAttribute("aria-pressed", String(b.dataset[attr] === String(value)));
	};
	const swatches = [...$("colors").querySelectorAll("button")];
	for (const b of swatches) b.setAttribute("aria-pressed", String(b.dataset.color === annot.color));
	$("colors").querySelector(".custom").setAttribute("aria-pressed", String(!swatches.some((b) => b.dataset.color === annot.color)));
	pressed("widths", "width", annot.width);
	pressed("sizes", "size", annot.size);
	pressed("variants", "variant", annot.variant);
	pressed("spot-shapes", "spot", annot.spot);
	pressed("dims", "dim", annot.dim);
	pressed("zooms", "zoom", annot.zoom);
	$("connector").checked = annot.connector;
	$("emoji-glyph").textContent = annot.emoji || "🙂";
	const o = selObj();
	if (o?.type === "step") {
		const n = A.stepNumbers(objs());
		$("step-label").textContent = `Step ${n.get(o.id)} of ${n.size}`;
		$("step-earlier").disabled = n.get(o.id) === 1;
		$("step-later").disabled = n.get(o.id) === n.size;
	}
	if (textBox) {
		textBox.color = annot.color;
		textBox.size = px(annot.size);
		styleTextBox();
	}
}

/** Selecting an annotation loads its style into the options, so they show (and edit) what it uses. */
function loadStyle(o) {
	if (o.color && o.type !== "emoji") annot.color = o.color;
	if (o.width && o.type !== "highlight") annot.width = nearest(o.width / devicePixelRatio, [2, 4, 8]);
	if (SIZE_FACTOR[o.type]) annot.size = presetFor(o);
	if (o.type === "pointer") annot.variant = o.variant;
	if (o.type === "spotlight") {
		annot.spot = o.shape;
		annot.dim = o.dim;
	}
	if (o.type === "magnify") {
		annot.zoom = o.zoom;
		annot.connector = o.connector;
	}
	if (o.type === "emoji") annot.emoji = o.char;
}

/** Changes the selected annotation (one undo step) if the option applies to it. */
function editSelected(types, fn) {
	const o = selObj();
	if (!o || !types.includes(o.type)) return;
	record();
	fn(o);
	render();
	syncControls();
}

const COLORED = ["arrow", "rect", "pen", "text", "highlight", "step", "pointer", "magnify"];

function setColor(color) {
	annot.color = color;
	syncControls();
	editSelected(COLORED, (o) => (o.color = color));
	textBox?.input.focus();
}

for (const b of $("shapes").children) b.addEventListener("click", () => selectShape(b.dataset.shape));
for (const b of $("colors").querySelectorAll("button")) b.addEventListener("click", () => setColor(b.dataset.color));
$("color-custom").addEventListener("input", (e) => setColor(e.target.value));
for (const b of $("widths").children)
	b.addEventListener("click", () => {
		annot.width = Number(b.dataset.width);
		syncControls();
		editSelected(["arrow", "rect", "pen", "magnify"], (o) => (o.width = px(annot.width)));
	});
for (const b of $("sizes").children)
	b.addEventListener("click", () => {
		annot.size = Number(b.dataset.size);
		syncControls();
		editSelected(Object.keys(SIZE_FACTOR), (o) => {
			if (o.type === "step") o.r = sizeFor("step");
			else o.size = sizeFor(o.type);
		});
		textBox?.input.focus();
	});
for (const b of $("variants").children)
	b.addEventListener("click", () => {
		annot.variant = b.dataset.variant;
		syncControls();
		editSelected(["pointer"], (o) => (o.variant = annot.variant));
	});
for (const b of $("spot-shapes").children)
	b.addEventListener("click", () => {
		annot.spot = b.dataset.spot;
		syncControls();
		editSelected(["spotlight"], (o) => (o.shape = annot.spot));
	});
for (const b of $("dims").children)
	b.addEventListener("click", () => {
		annot.dim = Number(b.dataset.dim);
		syncControls();
		// All spotlights share one dimmed layer, so they share its strength.
		editSelected(["spotlight"], () => objs().forEach((s) => s.type === "spotlight" && (s.dim = annot.dim)));
	});
for (const b of $("zooms").children)
	b.addEventListener("click", () => {
		annot.zoom = Number(b.dataset.zoom);
		syncControls();
		editSelected(["magnify"], (o) => (o.zoom = annot.zoom));
	});
$("connector").addEventListener("change", (e) => {
	annot.connector = e.target.checked;
	editSelected(["magnify"], (o) => (o.connector = annot.connector));
});
$("emoji-pick").addEventListener("click", () => openPicker($("emoji-pick"), pickEmoji));
$("step-earlier").addEventListener("click", () => reorderStep(-1));
$("step-later").addEventListener("click", () => reorderStep(1));
$("delete-sel").addEventListener("click", deleteSelected);

function pickEmoji(char) {
	annot.emoji = char;
	updateControls();
	editSelected(["emoji"], (o) => (o.char = char));
}

function reorderStep(dir) {
	const o = selObj();
	if (o?.type !== "step") return;
	const before = snap(parts[active]);
	if (!A.moveStep(objs(), o.id, dir)) return;
	record(parts[active], before);
	render();
	syncControls();
}

function deleteSelected() {
	const o = selObj();
	if (!o) return;
	record();
	parts[active].objects = objs().filter((x) => x !== o);
	selected = null;
	render();
	updateControls();
}

/** Adds a finished annotation: one undo step. */
function add(o) {
	o.id = A.newId();
	record();
	if (o.type === "spotlight") objs().forEach((s) => s.type === "spotlight" && (s.dim = o.dim));
	objs().push(o);
	// Drawing just the new one on top is exact, except for spotlights (one layer underneath).
	if (o.type === "spotlight") render();
	else {
		A.drawObject(view.getContext("2d"), o, { base: baseOf(parts[active]), numbers: A.stepNumbers(objs()) });
		updateUndo();
	}
}

function annotDown(e) {
	if (e.button !== 0 || e.target === textBox?.input) return;
	e.preventDefault();
	if (textBox) return commitText(); // clicking elsewhere finishes the text being typed
	const p = toImage(e);
	const shape = annot.shape;
	if (shape === "select") return selectDown(e, p);
	if (shape === "text") return openTextBox(p);
	if (shape === "step") return add({ type: "step", at: p, r: sizeFor("step"), color: annot.color, seq: A.nextSeq(objs()) });
	if (shape === "pointer") return add({ type: "pointer", variant: annot.variant, at: p, size: sizeFor("pointer"), color: annot.color });
	if (shape === "emoji") {
		if (!annot.emoji) return openPicker($("emoji-pick"), pickEmoji);
		return add({ type: "emoji", at: p, size: sizeFor("emoji"), char: annot.emoji });
	}
	overlay.setPointerCapture(e.pointerId);
	const base = { type: shape, color: annot.color, width: px(annot.width) };
	if (shape === "pen") stroke = { ...base, points: [p] };
	else if (shape === "arrow") stroke = { ...base, points: [p, p] };
	else stroke = { ...base, start: p, rect: { x: p.x, y: p.y, w: 0, h: 0 } }; // rect, highlight, spotlight, magnify
	sizePreview();
	drawPreview();
}

function annotMove(e) {
	const p = toImage(e);
	if (drag) return dragMove(p);
	if (!stroke) return;
	if (stroke.type === "pen") {
		const last = stroke.points[stroke.points.length - 1];
		if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5) return;
		stroke.points.push(p);
	} else if (stroke.type === "arrow") stroke.points[1] = p;
	else {
		const s0 = stroke.start;
		stroke.rect = { x: Math.min(s0.x, p.x), y: Math.min(s0.y, p.y), w: Math.abs(p.x - s0.x), h: Math.abs(p.y - s0.y) };
	}
	drawPreview();
}

function annotUp() {
	if (drag) return dragEnd();
	if (!stroke) return;
	const a = stroke;
	stroke = null;
	clearPreview();
	delete a.start;
	if (a.type === "pen") return add(a);
	if (a.type === "arrow") return Math.hypot(a.points[1].x - a.points[0].x, a.points[1].y - a.points[0].y) >= 3 && add(a);
	const min = a.type === "spotlight" || a.type === "magnify" ? 6 : 3;
	if (a.rect.w < min || a.rect.h < min) return;
	if (a.type === "spotlight") return add({ type: "spotlight", shape: annot.spot, rect: a.rect, dim: annot.dim });
	if (a.type === "magnify") {
		const rect = A.placeCallout(a.rect, annot.zoom, view.width, view.height, px(20));
		return add({
			type: "magnify",
			src: { x: a.rect.x + a.rect.w / 2, y: a.rect.y + a.rect.h / 2 },
			rect,
			zoom: annot.zoom,
			color: annot.color,
			width: px(annot.width),
			connector: annot.connector,
		});
	}
	if (a.type === "highlight") delete a.width;
	add(a);
}

// ---------- select, move, resize ----------

function selectDown(e, p) {
	const handle = e.target.dataset?.handle;
	const cur = selObj();
	overlay.setPointerCapture(e.pointerId);
	if (handle && cur) return startDrag(handle === "src" ? "src" : handle.startsWith("p") ? "end" : "resize", cur, p, handle);
	const hit = A.hitTest(objs(), p, tol());
	selected = hit?.id ?? null;
	if (hit) loadStyle(hit);
	updateControls();
	updateSelection();
	if (hit) startDrag("move", hit, p);
}

function startDrag(kind, o, p, handle) {
	drag = { kind, id: o.id, start: p, orig: structuredClone(o), B: A.bounds(o), handle, before: snap(parts[active]), moved: false };
}

function dragMove(p) {
	const i = objs().findIndex((o) => o.id === drag.id);
	if (i < 0) return;
	if (!drag.moved) {
		if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < tol() / 2) return;
		// While dragging, the full-size image shows only the base; the annotations are
		// drawn on the screen-sized preview, which stays fast on huge captures.
		drag.moved = true;
		render({ baseOnly: true });
		sizePreview();
	}
	const { orig } = drag;
	const dx = p.x - drag.start.x;
	const dy = p.y - drag.start.y;
	let o = structuredClone(orig);
	if (drag.kind === "move") A.translate(o, dx, dy);
	else if (drag.kind === "src") o.src = { x: orig.src.x + dx, y: orig.src.y + dy };
	else if (drag.kind === "end") o.points[drag.handle === "p0" ? 0 : 1] = p;
	else o = A.fitTo(orig, drag.B, A.resizeBox(drag.B, drag.handle, p, A.UNIFORM.has(o.type), tol()));
	objs()[i] = o;
	drawPreview();
	updateSelection();
}

function dragEnd() {
	const d = drag;
	drag = null;
	if (!d.moved) return;
	record(parts[active], d.before);
	clearPreview();
	render();
	syncControls();
}

/** Selection box and handles, as positioned DOM elements over the image. */
function updateSelection() {
	for (const el of overlay.querySelectorAll(".sel, .sel-src, .h")) el.remove();
	const o = selObj();
	if (!o || annot.shape !== "select") return;
	const handle = (name, x, y, parent = overlay) => {
		const h = document.createElement("span");
		h.className = `h h-${name}`;
		h.dataset.handle = name;
		if (parent === overlay) {
			h.style.left = `${(x / view.width) * 100}%`;
			h.style.top = `${(y / view.height) * 100}%`;
		}
		parent.appendChild(h);
	};
	const box = document.createElement("div");
	box.className = "sel";
	placeBox(box, A.bounds(o));
	overlay.appendChild(box);
	if (o.type === "arrow") {
		box.classList.add("bare");
		handle("p0", o.points[0].x, o.points[0].y);
		handle("p1", o.points[1].x, o.points[1].y);
	} else for (const c of ["nw", "ne", "sw", "se"]) handle(c, 0, 0, box);
	if (o.type === "magnify") {
		const src = document.createElement("div");
		src.className = "sel-src";
		src.dataset.handle = "src";
		src.title = "Drag to choose what's magnified";
		placeBox(src, A.magnifySource(o));
		overlay.appendChild(src);
	}
}

overlay.addEventListener("dblclick", (e) => {
	if (tool?.kind !== "annotate" || annot.shape !== "select") return;
	const o = A.hitTest(objs(), toImage(e), tol());
	if (o?.type === "text") openTextBox(o.at, o);
});

// The preview canvas covers only the visible part of the image, so drawing stays
// smooth on very tall full-page captures and at actual size.
let pv = { k: 1, tx: 0, ty: 0 };

function sizePreview() {
	const ob = overlay.getBoundingClientRect();
	const sb = stage.getBoundingClientRect();
	const left = Math.max(ob.left, sb.left);
	const top = Math.max(ob.top, sb.top);
	const w = Math.max(1, Math.min(ob.right, sb.right) - left);
	const h = Math.max(1, Math.min(ob.bottom, sb.bottom) - top);
	const dpr = devicePixelRatio;
	Object.assign(preview.style, { left: `${left - ob.left}px`, top: `${top - ob.top}px`, width: `${w}px`, height: `${h}px` });
	preview.width = Math.max(1, Math.round(w * dpr));
	preview.height = Math.max(1, Math.round(h * dpr));
	pv = { k: (ob.width / view.width) * dpr, tx: -(left - ob.left) * dpr, ty: -(top - ob.top) * dpr };
}

function drawPreview() {
	const g = preview.getContext("2d");
	g.setTransform(1, 0, 0, 1, 0, 0);
	g.clearRect(0, 0, preview.width, preview.height);
	g.setTransform(pv.k, 0, 0, pv.k, pv.tx, pv.ty);
	const base = baseOf(parts[active]);
	if (drag?.moved) A.drawObjects(g, objs(), base);
	else if (stroke?.type === "spotlight") A.drawSpotlights(g, [{ rect: stroke.rect, shape: annot.spot, dim: annot.dim }], base.width, base.height);
	else if (stroke?.type === "magnify") {
		g.setLineDash([6 / pv.k * devicePixelRatio, 4 / pv.k * devicePixelRatio]);
		g.lineWidth = (1.5 / pv.k) * devicePixelRatio;
		g.strokeStyle = annot.color;
		g.strokeRect(stroke.rect.x, stroke.rect.y, stroke.rect.w, stroke.rect.h);
	} else if (stroke) A.drawObject(g, stroke, { base });
}

function clearPreview() {
	const g = preview.getContext("2d");
	g.setTransform(1, 0, 0, 1, 0, 0);
	g.clearRect(0, 0, preview.width, preview.height);
}

stage.addEventListener("scroll", () => {
	if (drag?.moved || stroke) {
		sizePreview();
		drawPreview();
	}
});

// ---------- text ----------

function openTextBox(at, edit = null) {
	const input = document.createElement("input");
	input.type = "text";
	input.className = "text-input";
	input.maxLength = 200;
	input.setAttribute("aria-label", "Annotation text");
	textBox = { input, at, size: edit ? edit.size : px(annot.size), color: edit ? edit.color : annot.color, editId: edit?.id };
	if (edit) {
		input.value = edit.text;
		render(); // hide the text being edited while its box is open
	}
	styleTextBox();
	input.addEventListener("keydown", (e) => {
		// Typing must never trigger viewer shortcuts (c, r, z, a, Ctrl+Z...).
		e.stopPropagation();
		if (e.key === "Enter") {
			e.preventDefault();
			commitText();
		} else if (e.key === "Escape") {
			e.preventDefault();
			removeTextBox();
		}
	});
	overlay.appendChild(input);
	input.focus();
	if (edit) input.select();
}

function styleTextBox() {
	const k = overlay.getBoundingClientRect().width / view.width; // screen px per image px
	Object.assign(textBox.input.style, {
		left: `${(textBox.at.x / view.width) * 100}%`,
		top: `${(textBox.at.y / view.height) * 100}%`,
		fontSize: `${textBox.size * k}px`,
		height: `${textBox.size * k * 1.2}px`,
		color: textBox.color,
	});
}

function removeTextBox() {
	const editing = textBox?.editId;
	textBox?.input.remove();
	textBox = null;
	if (editing) render();
}

function commitText() {
	if (!textBox) return;
	const { input, at, size, color, editId } = textBox;
	const text = input.value.trim();
	if (editId) {
		const o = objs().find((x) => x.id === editId);
		textBox.input.remove();
		textBox = null;
		if (o && (text !== o.text || size !== o.size || color !== o.color)) {
			record();
			if (text) Object.assign(o, { text, size, color });
			else parts[active].objects = objs().filter((x) => x !== o);
			if (!text) selected = null;
		}
		render();
		updateControls();
		return;
	}
	removeTextBox();
	if (text) add({ type: "text", at, text, size, color });
}

// ---------- output ----------

function encode(canvas, fmt) {
	return new Promise((resolve, reject) =>
		canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Encoding failed"))), MIME[fmt], fmt === "png" ? undefined : settings.quality / 100),
	);
}

async function finalBlob(canvas, fmt) {
	let blob = await encode(canvas, fmt);
	if (capture.metadata) {
		blob = await addMetadata(blob, MIME[fmt], metadataFields({ url: capture.url, title: capture.title, captured: new Date(capture.created) }));
	}
	return blob;
}

/** A part with every annotation drawn in, at full resolution: what Save and Copy produce. */
const partCanvas = (i) => compose(parts[i], document.createElement("canvas"));

function filenameFor(i, fmt) {
	const base = buildFilename(settings.filenameTemplate, {
		url: capture.url,
		title: capture.title,
		date: new Date(capture.created),
		mode: capture.mode,
	});
	return `${base}${parts.length > 1 ? `-part${i + 1}` : ""}.${EXT[fmt]}`;
}

async function save(i = active) {
	if (tool) applyTool();
	const fmt = format;
	const name = filenameFor(i, fmt);
	try {
		const blob = await finalBlob(partCanvas(i), fmt);
		if (settings.saveBehavior === "ask" && "showSaveFilePicker" in window) {
			let handle;
			try {
				handle = await window.showSaveFilePicker({
					id: "frame-save", // the browser remembers the last folder used
					suggestedName: name,
					types: [{ description: `${fmt.toUpperCase()} image`, accept: { [MIME[fmt]]: [`.${EXT[fmt]}`] } }],
				});
			} catch (err) {
				if (err?.name === "AbortError") return false;
				throw err;
			}
			const w = await handle.createWritable();
			await w.write(blob);
			await w.close();
			toast(`Saved ${handle.name}`);
		} else {
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = name;
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
			toast(`Saved ${name}`);
		}
		return true;
	} catch (err) {
		toast(`Couldn't save: ${err.message || err}`, true);
		return false;
	}
}

async function saveAll() {
	for (let i = 0; i < parts.length; i++) {
		if ((await save(i)) === false && settings.saveBehavior === "ask") return;
	}
}

async function copy() {
	if (tool) applyTool();
	try {
		// The clipboard only accepts PNG images. Passing a promise keeps the user gesture alive.
		await navigator.clipboard.write([new ClipboardItem({ "image/png": encode(partCanvas(active), "png") })]);
		toast("Copied to clipboard");
	} catch (err) {
		toast(`Couldn't copy: ${err.message || err}`, true);
	}
}

$("format").addEventListener("change", (e) => {
	if (FORMATS.includes(e.target.value)) format = e.target.value;
});
$("save").addEventListener("click", () => save());
$("save-all").addEventListener("click", saveAll);
$("copy").addEventListener("click", copy);

// ---------- keyboard ----------

/** Keys that only mean something while annotating. Returns true if handled. */
function annotateKey(e, k) {
	const o = selObj();
	if (k === "v") selectShape("select");
	else if ((e.key === "Delete" || e.key === "Backspace") && o) deleteSelected();
	else if (e.key.startsWith("Arrow") && o) {
		const d = px(e.shiftKey ? 10 : 1);
		const [dx, dy] = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
		record();
		A.translate(o, dx, dy);
		render();
	} else if ((e.key === "[" || e.key === "]") && o?.type === "step") reorderStep(e.key === "[" ? -1 : 1);
	else if (e.key === "Escape" && o) {
		selected = null;
		updateControls();
		updateSelection();
	} else return false;
	return true;
}

document.addEventListener("keydown", (e) => {
	if (e.target.closest?.(".emoji-pop")) return; // the picker's own search box and keys
	if (e.target.closest?.("select, input")) {
		if (e.key !== "Enter" && e.key !== "Escape") return;
	}
	const mod = e.ctrlKey || e.metaKey;
	const k = e.key.toLowerCase();
	if (mod && k === "s") (e.shiftKey && parts.length > 1 ? saveAll() : save());
	else if (mod && k === "c" && !String(getSelection())) copy();
	else if (mod && ((k === "z" && e.shiftKey) || k === "y")) redo();
	else if (mod && k === "z") undo();
	else if (!mod && !e.altKey && tool?.kind === "annotate" && annotateKey(e, k));
	else if (!mod && !e.altKey && k === "c") startTool("crop");
	else if (!mod && !e.altKey && k === "r") startTool("redact");
	else if (!mod && !e.altKey && k === "z") $("zoom").click();
	else if (!mod && !e.altKey && k === "a") startTool("annotate");
	else if (e.key === "Escape" && pickerOpen()) closePicker();
	else if (e.key === "Escape" && tool) cancelTool();
	else if (e.key === "Enter" && tool?.kind === "annotate") return;
	else if (e.key === "Enter" && tool) applyTool();
	else return;
	e.preventDefault();
});

// ---------- toast ----------

let toastTimer;
function toast(msg, bad = false) {
	toastEl.textContent = msg;
	toastEl.classList.toggle("bad", bad);
	toastEl.classList.add("show");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

init();
