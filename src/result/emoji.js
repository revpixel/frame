// The emoji picker: emoji-picker-element, bundled in src/vendor and loaded the
// first time it's opened. Its emoji data is a file inside the extension, so
// nothing is ever downloaded. The picker keeps that data, and a count of the
// emoji you use most (for its "Frequently used" row), in its own local
// IndexedDB database; none of it leaves the device.

const DATA = new URL("../vendor/emoji-picker-element/data.json", import.meta.url).href;

let pop = null;
let picker = null;
let onPick = null;
let returnFocus = null;

export const isOpen = () => !!pop && !pop.hidden;

async function build() {
	const { default: Picker } = await import("../vendor/emoji-picker-element/picker.js");
	pop = document.createElement("div");
	pop.className = "emoji-pop";
	pop.setAttribute("role", "dialog");
	pop.setAttribute("aria-label", "Choose an emoji");
	pop.hidden = true;
	picker = new Picker({ dataSource: DATA, locale: "en" });
	picker.addEventListener("emoji-click", (e) => {
		const char = e.detail.unicode;
		close();
		onPick?.(char, e.detail.emoji?.annotation || "");
	});
	pop.appendChild(picker);
	// Keys typed in the picker's search box must never reach the viewer's shortcuts.
	pop.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			e.preventDefault();
			close();
		}
		e.stopPropagation();
	});
	document.body.appendChild(pop);
	document.addEventListener("pointerdown", (e) => {
		if (isOpen() && !e.composedPath().includes(pop) && !e.composedPath().includes(returnFocus)) close();
	});
	addEventListener("resize", () => isOpen() && place());
}

function place() {
	const a = returnFocus.getBoundingClientRect();
	const w = pop.offsetWidth;
	pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, a.left))}px`;
	pop.style.top = `${a.bottom + 6}px`;
}

/** Opens the picker under `anchor`; `pick(char, name)` is called with the chosen emoji. */
export async function openPicker(anchor, pick) {
	if (!pop) await build();
	onPick = pick;
	returnFocus = anchor;
	pop.hidden = false;
	anchor.setAttribute("aria-expanded", "true");
	place();
	// Focus the search box so typing searches straight away.
	requestAnimationFrame(() => picker.shadowRoot?.querySelector("input")?.focus());
}

export function close() {
	if (!isOpen()) return;
	pop.hidden = true;
	returnFocus?.setAttribute("aria-expanded", "false");
	returnFocus?.focus();
}
