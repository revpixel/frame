// Annotation objects: what each kind is, and how it's drawn, hit-tested,
// moved and resized. Every kind goes through the same few functions, so the
// editor has one way of selecting and editing, and Save / Copy draw exactly
// what the screen shows.
//
// Coordinates are image pixels of the part as it currently is (after any crop).
// Objects are plain data, so undo/redo can snapshot them with structuredClone.
//
//   arrow     { points: [p0, p1], color, width }
//   rect      { rect, color, width }                 outline
//   highlight { rect, color }                        translucent fill
//   pen       { points: [...], color, width }
//   text      { at (top-left), text, size, color }
//   step      { at (centre), r, color, seq }         numbered marker; number = rank of seq
//   emoji     { at (centre), size, char }
//   pointer   { at (tip), size, color, variant: "cursor" | "click" }
//   spotlight { rect, shape: "rect" | "ellipse", dim }
//   magnify   { rect (callout), src (centre of the source area), zoom, color, width, connector }

export const TEXT_FONT = '"Space Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif';
// Same list the emoji picker uses, so a stamp looks exactly like it did in the picker.
export const EMOJI_FONT = '"Twemoji Mozilla", "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji", "EmojiOne Color", "Android Emoji", sans-serif';
export const HIGHLIGHT_ALPHA = 0.35;

let counter = 0;
export const newId = () => `o${++counter}`;

/** Kinds whose corner handles scale them evenly (they have no separate width and height). */
export const UNIFORM = new Set(["text", "emoji", "step", "pointer"]);

// ---------- numbered steps ----------

/** Map of step id → displayed number. Numbers follow `seq`, never position or drawing order. */
export function stepNumbers(objects) {
	const steps = objects.filter((o) => o.type === "step").sort((a, b) => a.seq - b.seq);
	return new Map(steps.map((s, i) => [s.id, i + 1]));
}

export const nextSeq = (objects) => objects.reduce((m, o) => (o.type === "step" ? Math.max(m, o.seq) : m), 0) + 1;

/** Moves a step one place earlier (-1) or later (+1) in the sequence. Returns false at either end. */
export function moveStep(objects, id, dir) {
	const steps = objects.filter((o) => o.type === "step").sort((a, b) => a.seq - b.seq);
	const i = steps.findIndex((s) => s.id === id);
	const j = i + dir;
	if (i < 0 || j < 0 || j >= steps.length) return false;
	[steps[i].seq, steps[j].seq] = [steps[j].seq, steps[i].seq];
	return true;
}

// ---------- drawing ----------

/**
 * Draws every annotation onto g. `base` is the image underneath (after crop and
 * redact); magnified callouts sample it, so they never show annotations, never
 * depend on each other, and can't reveal anything that was redacted.
 * Spotlights are one layer drawn first, so they dim the screenshot, not the
 * annotations on top of it.
 */
export function drawObjects(g, objects, base, { skip } = {}) {
	const numbers = stepNumbers(objects);
	const shown = skip ? objects.filter((o) => !skip.has(o.id)) : objects;
	const spots = shown.filter((o) => o.type === "spotlight");
	if (spots.length) drawSpotlights(g, spots, base.width, base.height);
	for (const o of shown) if (o.type !== "spotlight") drawObject(g, o, { base, numbers });
}

export function drawObject(g, o, { base, numbers } = {}) {
	g.save();
	g.lineCap = "round";
	g.lineJoin = "round";
	g.strokeStyle = g.fillStyle = o.color || "#000";
	g.lineWidth = o.width || 1;
	switch (o.type) {
		case "arrow":
			drawArrow(g, o.points[0], o.points[1], o.width);
			break;
		case "rect":
			g.strokeRect(o.rect.x, o.rect.y, o.rect.w, o.rect.h);
			break;
		case "highlight":
			g.globalAlpha = HIGHLIGHT_ALPHA;
			g.fillRect(o.rect.x, o.rect.y, o.rect.w, o.rect.h);
			break;
		case "pen": {
			const [p0, ...rest] = o.points;
			g.beginPath();
			g.moveTo(p0.x, p0.y);
			if (!rest.length) g.lineTo(p0.x + 0.01, p0.y); // a click leaves a dot
			for (const p of rest) g.lineTo(p.x, p.y);
			g.stroke();
			break;
		}
		case "text":
			g.font = `600 ${o.size}px ${TEXT_FONT}`;
			g.textBaseline = "top";
			g.fillText(o.text, o.at.x, o.at.y);
			break;
		case "step":
			drawStep(g, o, numbers?.get(o.id) ?? 1);
			break;
		case "emoji":
			drawEmoji(g, o);
			break;
		case "pointer":
			drawPointer(g, o);
			break;
		case "spotlight":
			drawSpotlights(g, [o], base?.width ?? 1e6, base?.height ?? 1e6);
			break;
		case "magnify":
			if (base) drawMagnify(g, o, base);
			break;
	}
	g.restore();
}

export function drawArrow(g, from, to, width) {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const len = Math.hypot(dx, dy) || 1;
	const head = Math.min(len, Math.max(width * 4, 12));
	const ux = dx / len;
	const uy = dy / len;
	// End the shaft inside the head so its round cap doesn't poke out past the tip.
	g.beginPath();
	g.moveTo(from.x, from.y);
	g.lineTo(to.x - ux * head * 0.8, to.y - uy * head * 0.8);
	g.stroke();
	const spread = head * 0.55;
	const hx = to.x - ux * head;
	const hy = to.y - uy * head;
	g.beginPath();
	g.moveTo(to.x, to.y);
	g.lineTo(hx - uy * spread, hy + ux * spread);
	g.lineTo(hx + uy * spread, hy - ux * spread);
	g.closePath();
	g.fill();
}

/** Black or white, whichever reads better on `hex`. */
export function contrast(hex) {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
	const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	return lum > 0.4 ? "#000000" : "#ffffff";
}

function drawStep(g, o, n) {
	const { x, y } = o.at;
	g.shadowColor = "rgba(0, 0, 0, 0.35)";
	g.shadowBlur = o.r * 0.35;
	g.shadowOffsetY = o.r * 0.08;
	g.beginPath();
	g.arc(x, y, o.r, 0, Math.PI * 2);
	g.fillStyle = o.color;
	g.fill();
	g.shadowColor = "transparent";
	// A thin ring in the number's colour keeps the marker readable on a background of the same colour.
	const ink = contrast(o.color);
	g.lineWidth = Math.max(1, o.r * 0.12);
	g.strokeStyle = ink === "#000000" ? "rgba(0,0,0,0.35)" : "rgba(255,255,255,0.9)";
	g.stroke();
	g.fillStyle = ink;
	const label = String(n);
	g.font = `700 ${o.r * (label.length > 2 ? 0.8 : label.length > 1 ? 0.95 : 1.15)}px ${TEXT_FONT}`;
	g.textAlign = "center";
	g.textBaseline = "alphabetic";
	const m = g.measureText(label);
	// Centre on the digits' real ink, not the font's line box.
	g.fillText(label, x, y + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
}

function emojiMetrics(g, o) {
	g.font = `${o.size}px ${EMOJI_FONT}`;
	g.textAlign = "left";
	g.textBaseline = "alphabetic";
	return g.measureText(o.char);
}

function drawEmoji(g, o) {
	const m = emojiMetrics(g, o);
	const w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
	const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
	// Centre the glyph's actual ink on `at`; emoji fonts sit differently on the baseline.
	const x = o.at.x - w / 2 + m.actualBoundingBoxLeft;
	const y = o.at.y - h / 2 + m.actualBoundingBoxAscent;
	g.fillText(o.char, x, y);
}

// A classic arrow pointer, tip at (0, 0), 18 units tall.
const CURSOR = [
	[0, 0],
	[0, 15.5],
	[3.7, 12.1],
	[6.3, 18],
	[8.9, 16.9],
	[6.4, 11.1],
	[11.2, 11.1],
];
const CURSOR_W = 11.2 / 18;

function drawPointer(g, o) {
	const { x, y } = o.at;
	const s = o.size / 18;
	if (o.variant === "click") {
		const R = o.size * 0.42;
		g.beginPath();
		g.arc(x, y, R, 0, Math.PI * 2);
		g.globalAlpha = 0.22;
		g.fillStyle = o.color;
		g.fill();
		g.globalAlpha = 0.9;
		g.lineWidth = Math.max(1, o.size * 0.07);
		g.strokeStyle = o.color;
		g.stroke();
		g.globalAlpha = 1;
	}
	g.beginPath();
	CURSOR.forEach(([cx, cy], i) => (i ? g.lineTo(x + cx * s, y + cy * s) : g.moveTo(x + cx * s, y + cy * s)));
	g.closePath();
	g.shadowColor = "rgba(0, 0, 0, 0.3)";
	g.shadowBlur = o.size * 0.12;
	g.shadowOffsetY = o.size * 0.04;
	g.fillStyle = o.color;
	g.fill();
	g.shadowColor = "transparent";
	g.lineWidth = Math.max(1, o.size * 0.065);
	g.strokeStyle = contrast(o.color);
	g.stroke();
}

function spotPath(g, s) {
	const { x, y, w, h } = s.rect;
	if (s.shape === "ellipse") g.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
	else g.rect(x, y, w, h);
}

/** Dims everything outside the union of the spotlights. */
export function drawSpotlights(g, spots, W, H) {
	g.save();
	// Clipping to "outside hole 1", then "outside hole 2"... leaves the area outside all
	// of them, so overlapping spotlights join up instead of cancelling each other out.
	for (const s of spots) {
		g.beginPath();
		g.rect(0, 0, W, H);
		spotPath(g, s);
		g.clip("evenodd");
	}
	g.fillStyle = `rgba(0, 0, 0, ${Math.max(...spots.map((s) => s.dim))})`;
	g.fillRect(0, 0, W, H);
	g.restore();
}

/** The area a callout shows, in image pixels. */
export function magnifySource(o) {
	const w = o.rect.w / o.zoom;
	const h = o.rect.h / o.zoom;
	return { x: o.src.x - w / 2, y: o.src.y - h / 2, w, h };
}

function drawMagnify(g, o, base) {
	const s = magnifySource(o);
	const r = o.rect;
	const lw = o.width;
	if (o.connector) {
		const a = edgePoint(s, center(r));
		const b = edgePoint(r, center(s));
		g.lineWidth = Math.max(1, lw * 0.6);
		g.beginPath();
		g.moveTo(a.x, a.y);
		g.lineTo(b.x, b.y);
		g.stroke();
	}
	g.lineWidth = Math.max(1, lw * 0.6);
	g.strokeRect(s.x, s.y, s.w, s.h);

	const radius = Math.min(lw * 2, r.w / 4, r.h / 4);
	g.save();
	g.beginPath();
	g.roundRect(r.x, r.y, r.w, r.h, radius);
	g.clip();
	g.fillStyle = "#808080"; // only shows where the source runs off the image
	g.fillRect(r.x, r.y, r.w, r.h);
	// Straight from the full-resolution image. Whole-number zooms keep every pixel sharp.
	g.imageSmoothingEnabled = !Number.isInteger(o.zoom);
	g.imageSmoothingQuality = "high";
	const sx = Math.max(0, s.x);
	const sy = Math.max(0, s.y);
	const ex = Math.min(base.width, s.x + s.w);
	const ey = Math.min(base.height, s.y + s.h);
	if (ex > sx && ey > sy) {
		g.drawImage(base, sx, sy, ex - sx, ey - sy, r.x + (sx - s.x) * o.zoom, r.y + (sy - s.y) * o.zoom, (ex - sx) * o.zoom, (ey - sy) * o.zoom);
	}
	g.restore();
	g.lineWidth = lw;
	g.beginPath();
	g.roundRect(r.x, r.y, r.w, r.h, radius);
	g.stroke();
}

const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Where the line from r's centre towards p leaves r. */
function edgePoint(r, p) {
	const c = center(r);
	const dx = p.x - c.x;
	const dy = p.y - c.y;
	if (!dx && !dy) return c;
	const t = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity);
	return { x: c.x + dx * t, y: c.y + dy * t };
}

// ---------- geometry ----------

let measureCtx;
const measure = () => (measureCtx ??= new OffscreenCanvas(1, 1).getContext("2d"));

/** Bounding box of an object in image pixels (used for selection and resizing). */
export function bounds(o) {
	switch (o.type) {
		case "rect":
		case "highlight":
		case "spotlight":
		case "magnify":
			return { ...o.rect };
		case "arrow":
		case "pen": {
			const xs = o.points.map((p) => p.x);
			const ys = o.points.map((p) => p.y);
			const x = Math.min(...xs);
			const y = Math.min(...ys);
			return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
		}
		case "text": {
			const g = measure();
			g.font = `600 ${o.size}px ${TEXT_FONT}`;
			return { x: o.at.x, y: o.at.y, w: Math.max(o.size * 0.5, g.measureText(o.text).width), h: o.size * 1.15 };
		}
		case "step":
			return { x: o.at.x - o.r, y: o.at.y - o.r, w: o.r * 2, h: o.r * 2 };
		case "emoji": {
			const m = emojiMetrics(measure(), o);
			const w = Math.max(o.size * 0.6, m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
			const h = Math.max(o.size * 0.6, m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
			return { x: o.at.x - w / 2, y: o.at.y - h / 2, w, h };
		}
		case "pointer": {
			if (o.variant === "click") {
				const R = o.size * 0.42;
				return { x: o.at.x - R, y: o.at.y - R, w: R + Math.max(R, o.size * CURSOR_W), h: R + Math.max(R, o.size) };
			}
			return { x: o.at.x, y: o.at.y, w: o.size * CURSOR_W, h: o.size };
		}
	}
	return { x: 0, y: 0, w: 0, h: 0 };
}

function segDist(p, a, b) {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const inside = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;

/** Does a click at p (image px) land on o? `tol` is the click tolerance in image px. */
export function hits(o, p, tol) {
	switch (o.type) {
		case "arrow":
			return segDist(p, o.points[0], o.points[1]) <= o.width / 2 + tol || Math.hypot(p.x - o.points[1].x, p.y - o.points[1].y) <= o.width * 3 + tol;
		case "pen":
			return o.points.length === 1
				? Math.hypot(p.x - o.points[0].x, p.y - o.points[0].y) <= o.width / 2 + tol
				: o.points.some((q, i) => i > 0 && segDist(p, o.points[i - 1], q) <= o.width / 2 + tol);
		case "rect": {
			// An outline is picked by its edge, so things drawn inside it stay clickable.
			const r = o.rect;
			const e = o.width / 2 + tol;
			return inside(p, r, e) && !inside({ x: p.x, y: p.y }, { x: r.x + e, y: r.y + e, w: r.w - 2 * e, h: r.h - 2 * e });
		}
		case "magnify":
			return inside(p, o.rect, tol);
		case "spotlight": {
			const { x, y, w, h } = o.rect;
			if (o.shape !== "ellipse") return inside(p, o.rect, tol);
			const nx = (p.x - (x + w / 2)) / (w / 2 + tol);
			const ny = (p.y - (y + h / 2)) / (h / 2 + tol);
			return nx * nx + ny * ny <= 1;
		}
		default:
			return inside(p, bounds(o), tol);
	}
}

/**
 * The topmost object at p. Spotlights are drawn underneath everything, so
 * they're only picked when nothing else is there.
 */
export function hitTest(objects, p, tol) {
	for (let i = objects.length - 1; i >= 0; i--) if (objects[i].type !== "spotlight" && hits(objects[i], p, tol)) return objects[i];
	for (let i = objects.length - 1; i >= 0; i--) if (objects[i].type === "spotlight" && hits(objects[i], p, tol)) return objects[i];
	return null;
}

/** Moves an object. A magnified callout moves on its own; its source stays put unless `withSource`. */
export function translate(o, dx, dy, withSource = false) {
	const mv = (p) => ({ x: p.x + dx, y: p.y + dy });
	if (o.points) o.points = o.points.map(mv);
	if (o.rect) o.rect = { ...o.rect, x: o.rect.x + dx, y: o.rect.y + dy };
	if (o.at) o.at = mv(o.at);
	if (o.src && withSource) o.src = mv(o.src);
}

/** After a crop, everything shifts with the image, sources included. */
export function translateAll(objects, dx, dy) {
	for (const o of objects) translate(o, dx, dy, true);
}

/**
 * Fits `orig` (with bounding box B) into box N. Rectangles take N exactly;
 * strokes are stretched; text, emoji, steps and pointers scale evenly.
 */
export function fitTo(orig, B, N) {
	const o = structuredClone(orig);
	const sx = B.w ? N.w / B.w : 1;
	const sy = B.h ? N.h / B.h : 1;
	const map = (p) => ({ x: N.x + (p.x - B.x) * sx, y: N.y + (p.y - B.y) * sy });
	switch (o.type) {
		case "rect":
		case "highlight":
		case "spotlight":
		case "magnify":
			o.rect = { ...N };
			break;
		case "pen":
		case "arrow":
			o.points = o.points.map(map);
			break;
		case "text":
			o.size = Math.max(4, orig.size * sx);
			o.at = { x: N.x, y: N.y };
			break;
		case "emoji":
			o.size = Math.max(6, orig.size * sx);
			o.at = { x: N.x + N.w / 2, y: N.y + N.h / 2 };
			break;
		case "step":
			o.r = Math.max(4, orig.r * sx);
			o.at = { x: N.x + N.w / 2, y: N.y + N.h / 2 };
			break;
		case "pointer":
			o.size = Math.max(6, orig.size * sx);
			o.at = map(orig.at);
			break;
	}
	return o;
}

/**
 * New box when a corner handle is dragged to p. `fixed` is the opposite corner.
 * Uniform kinds keep their proportions.
 */
export function resizeBox(B, handle, p, uniform, min = 4) {
	const fx = handle.includes("w") ? B.x + B.w : B.x;
	const fy = handle.includes("n") ? B.y + B.h : B.y;
	let w = Math.max(min, Math.abs(p.x - fx));
	let h = Math.max(min, Math.abs(p.y - fy));
	if (uniform && B.w && B.h) {
		const s = Math.max(w / B.w, h / B.h, min / Math.min(B.w, B.h));
		w = B.w * s;
		h = B.h * s;
	}
	const left = handle.includes("w") ? fx - w : fx;
	const top = handle.includes("n") ? fy - h : fy;
	return { x: left, y: top, w, h };
}

/** Places a new callout next to its source, inside the image where it fits. */
export function placeCallout(src, zoom, W, H, gap) {
	let w = src.w * zoom;
	let h = src.h * zoom;
	const k = Math.min(1, (W * 0.9) / w, (H * 0.9) / h);
	w *= k;
	h *= k;
	const tries = [
		{ x: src.x + src.w + gap, y: src.y + src.h / 2 - h / 2 },
		{ x: src.x - gap - w, y: src.y + src.h / 2 - h / 2 },
		{ x: src.x + src.w / 2 - w / 2, y: src.y + src.h + gap },
		{ x: src.x + src.w / 2 - w / 2, y: src.y - gap - h },
	];
	const fits = (r) => r.x >= 0 && r.y >= 0 && r.x + w <= W && r.y + h <= H;
	const pick = tries.find(fits) ?? tries[0];
	return {
		x: Math.round(Math.min(Math.max(0, pick.x), Math.max(0, W - w))),
		y: Math.round(Math.min(Math.max(0, pick.y), Math.max(0, H - h))),
		w: Math.round(w),
		h: Math.round(h),
	};
}
