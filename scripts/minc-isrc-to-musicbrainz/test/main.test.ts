import { JSDOM } from "jsdom";
import { fixtureHtml, loadFixture } from "./helpers";
import { enhanceModals, enhanceOpenModals, observeHostPage } from "../src/main";
import { parseProductModal } from "../src/parser";

vi.mock("../src/parser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/parser")>();
  return { ...actual, parseProductModal: vi.fn(actual.parseProductModal) };
});
const parseCalls = () => vi.mocked(parseProductModal).mock.calls.length;

function page(...fixtures: { name: string; open: boolean }[]): Document {
  const html = fixtures
    .map((f) => `<div class="modal${f.open ? " in" : ""}"><div class="modal-dialog large">${fixtureHtml(f.name)}</div></div>`)
    .join("");
  return new JSDOM(`<body>${html}</body>`).window.document;
}

/** The inner HTML of a fixture's `.modal-body`, to put into another body. */
const bodyHtml = (name: string): string => loadFixture(name).innerHTML;

const deps = { version: "1.0.0", search: async () => [], lookup: async () => { throw new Error("no lookup"); }, open: () => {} };

describe("enhanceOpenModals", () => {
  it("enhances only open modals, once", () => {
    const doc = page({ name: "single-cd", open: true }, { name: "cd-bluray", open: false });
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(enhanceOpenModals(doc, deps)).toBe(0);
    doc.querySelectorAll(".modal")[1].classList.add("in");
    expect(enhanceOpenModals(doc, deps)).toBe(1);
  });

  it("ignores open modals without a track table", () => {
    const doc = page({ name: "single-cd", open: true });
    doc.querySelector(".table_wrapper")!.remove();
    expect(enhanceOpenModals(doc, deps)).toBe(0);
  });

  it("enhances again when MINC replaces the contents of the same body", () => {
    const doc = page({ name: "single-cd", open: true });
    const body = doc.querySelector(".modal-body")!;
    expect(enhanceOpenModals(doc, deps)).toBe(1);

    body.innerHTML = bodyHtml("cd-bluray");
    expect(doc.querySelector(".modal-body")).toBe(body);
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(enhanceOpenModals(doc, deps)).toBe(0);

    body.innerHTML = bodyHtml("cd-bluray");
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
  });

  it("enhances a body that becomes complete after a failed first attempt", () => {
    const doc = page({ name: "single-cd", open: true });
    const body = doc.querySelector(".modal-body")!;
    doc.querySelectorAll(".table_wrapper").forEach((w) => w.classList.remove("table_wrapper"));
    expect(enhanceOpenModals(doc, deps)).toBe(0);
    expect(body.querySelector(".minc-isrc-mb-ui")).toBeNull();

    body.innerHTML = bodyHtml("single-cd");
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("observeHostPage", () => {
  it("runs when the host page opens a modal or changes a track cell", async () => {
    const doc = page({ name: "single-cd", open: false });
    let runs = 0;
    const observer = observeHostPage(doc, () => {
      runs += 1;
    });
    doc.querySelector(".modal")!.classList.add("in");
    await tick();
    expect(runs).toBe(1);
    doc.querySelector('td[data-th="ISRC"]')!.textContent = "JPVP01106909";
    await tick();
    expect(runs).toBe(2);
    (doc.querySelector('td[data-th="ISRC"]')!.firstChild as Text).data = "JPVP01106908";
    await tick();
    expect(runs).toBe(3);
    observer.disconnect();
  });

  it("ignores changes the panel makes to itself", async () => {
    const doc = page({ name: "single-cd", open: true });
    let runs = 0;
    const observer = observeHostPage(doc, () => {
      runs += 1;
      enhanceOpenModals(doc, deps);
    });
    enhanceOpenModals(doc, deps);
    await tick();
    expect(runs).toBe(0);
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    await tick();
    expect(doc.querySelector(".minc-isrc-mb-status")!.textContent).toBe("No MusicBrainz release found");
    expect(runs).toBe(0);
    observer.disconnect();
  });

  it("rebuilds the panel after a track cell change so the export uses the new ISRC", async () => {
    const doc = page({ name: "single-cd", open: true });
    const opened: string[] = [];
    const d = { ...deps, open: (u: string) => opened.push(u) };
    const observer = observeHostPage(doc, () => enhanceOpenModals(doc, d));
    enhanceOpenModals(doc, d);
    doc.querySelector('td[data-th="ISRC"]')!.textContent = "JPVP01106909";
    await tick();
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(opened).toHaveLength(1);
    expect(new URL(opened[0]).searchParams.get("isrc1-1")).toBe("JPVP01106909");
    observer.disconnect();
  });

  it("disables export when MINC removes the track list during a reload", async () => {
    const doc = page({ name: "single-cd", open: true });
    const observer = observeHostPage(doc, () => enhanceOpenModals(doc, deps));
    enhanceOpenModals(doc, deps);
    doc.querySelector(".table_wrapper")!.remove();
    await tick();
    expect(doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    expect(doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.disabled).toBe(true);
    observer.disconnect();
  });

  it("rebuilds the panel when MINC renames an ISRC cell's data-th, so the old ISRC is not exported", async () => {
    const doc = page({ name: "single-cd", open: true });
    const opened: string[] = [];
    const d = { ...deps, open: (u: string) => opened.push(u) };
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, d));
    enhanceOpenModals(doc, d);
    const cell = doc.querySelector('td[data-th="ISRC"]')!;
    const oldIsrc = cell.textContent!.trim();
    cell.setAttribute("data-th", "備考");
    await tick();
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(opened.join(" ")).not.toContain(oldIsrc);
    observer.disconnect();
  });

  it("disables export when MINC removes the class of a track list wrapper", async () => {
    const doc = page({ name: "single-cd", open: true });
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, deps));
    enhanceOpenModals(doc, deps);
    doc.querySelector(".table_wrapper")!.removeAttribute("class");
    await tick();
    expect(doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    expect(doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.disabled).toBe(true);
    observer.disconnect();
  });

  it("retires a panel whose body loses the modal-body class, so it does not export stale ISRCs", async () => {
    const doc = page({ name: "two-cd-dvd", open: true });
    const opened: string[] = [];
    const d = { ...deps, open: (u: string) => opened.push(u) };
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, d));
    enhanceOpenModals(doc, d);
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();

    doc.querySelector(".modal-body")!.classList.remove("modal-body");
    await tick();
    doc.querySelector('td[data-th="ISRC"]')!.textContent = "JPVP01106909";
    await tick();
    const open = doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(true);
    expect(doc.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);
    observer.disconnect();
  });

  it("ignores attribute changes outside the parsed parts and in the panel", async () => {
    const doc = page({ name: "single-cd", open: true });
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, deps));
    enhanceOpenModals(doc, deps);
    await tick();
    const before = parseCalls();
    doc.querySelector(".table_wrapper tr")!.classList.add("hover");
    await tick();
    doc.querySelector('td[data-th="ISRC"]')!.setAttribute("title", "x");
    await tick();
    doc.querySelector(".minc-isrc-mb-ui")!.classList.add("busy");
    await tick();
    expect(parseCalls()).toBe(before);
    observer.disconnect();
  });

  it("does not parse again for changes outside the modal's title, details, or track list", async () => {
    const doc = page({ name: "thirteen-discs", open: true }, { name: "single-cd", open: true });
    const outside = doc.createElement("div");
    outside.textContent = "0";
    doc.body.appendChild(outside);
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, deps));
    expect(enhanceOpenModals(doc, deps)).toBe(2);
    await tick();
    const before = parseCalls();

    for (let i = 1; i <= 3; i += 1) {
      outside.textContent = String(i);
      await tick();
    }
    doc.querySelector(".modal-alubum-list")!.textContent = "list";
    await tick();
    doc.querySelector(".modal-body")!.appendChild(doc.createElement("span"));
    await tick();
    expect(parseCalls()).toBe(before);

    // A track cell change reparses only the modal that holds it.
    doc.querySelector('td[data-th="ISRC"]')!.textContent = "JPVP01106909";
    await tick();
    expect(parseCalls()).toBe(before + 1);
    observer.disconnect();
  });

  it("does not parse again when the text of a track column the parser does not read changes", async () => {
    const doc = page({ name: "thirteen-discs", open: true });
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, deps));
    enhanceOpenModals(doc, deps);
    await tick();
    const before = parseCalls();
    const iv = doc.querySelector('td[data-th="IV"]')!;
    iv.textContent = "I";
    await tick();
    (iv.firstChild as Text).data = "V";
    await tick();
    iv.appendChild(doc.createElement("span"));
    await tick();
    expect(parseCalls()).toBe(before);

    // A row added to a track list is a structural change and still counts.
    const row = doc.querySelector(".cd-detail2-track-list tr:last-child")!;
    row.parentElement!.appendChild(row.cloneNode(true));
    await tick();
    expect(parseCalls()).toBe(before + 1);
    // So does a text change in a column the parser reads.
    (doc.querySelector('td[data-th="曲名"]')!.firstChild as Text).data = "x";
    await tick();
    expect(parseCalls()).toBe(before + 2);
    observer.disconnect();
  });

  it("adds the panel again when something removes it from an open modal", async () => {
    const doc = page({ name: "single-cd", open: true });
    let runs = 0;
    const observer = observeHostPage(doc, (modals) => {
      runs += 1;
      enhanceModals(modals, deps);
    });
    enhanceOpenModals(doc, deps);
    await tick();
    doc.querySelector(".minc-isrc-mb-ui")!.remove();
    await tick();
    await tick();
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    // The rebuild inserts a panel; that insertion does not start another run.
    expect(runs).toBe(1);
    observer.disconnect();
  });

  it("does not run for a panel that the script removes to rebuild it", async () => {
    const doc = page({ name: "single-cd", open: true });
    let runs = 0;
    const observer = observeHostPage(doc, () => {
      runs += 1;
    });
    enhanceOpenModals(doc, deps);
    await tick();
    // A cell change makes the script replace the panel: it removes the old one and adds a new one.
    doc.querySelector('td[data-th="ISRC"]')!.textContent = "JPVP01106909";
    enhanceOpenModals(doc, deps);
    await tick();
    expect(runs).toBe(1);
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    observer.disconnect();
  });

  it("does not run for a panel removed from a closed modal", async () => {
    const doc = page({ name: "single-cd", open: true });
    let runs = 0;
    const observer = observeHostPage(doc, () => {
      runs += 1;
    });
    enhanceOpenModals(doc, deps);
    doc.querySelector(".modal")!.classList.remove("in");
    await tick();
    const before = runs;
    doc.querySelector(".minc-isrc-mb-ui")!.remove();
    await tick();
    expect(runs).toBe(before);
    observer.disconnect();
  });

  it("enhances a modal that the host page inserts already open", async () => {
    const doc = page();
    const observer = observeHostPage(doc, (modals) => enhanceModals(modals, deps));
    const holder = doc.createElement("div");
    holder.innerHTML = `<div class="modal in"><div class="modal-dialog large">${fixtureHtml("single-cd")}</div></div>`;
    doc.body.appendChild(holder);
    await tick();
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    observer.disconnect();
  });
});
