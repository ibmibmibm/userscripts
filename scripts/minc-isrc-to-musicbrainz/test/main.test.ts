import { JSDOM } from "jsdom";
import { fixtureHtml, loadFixture } from "./helpers";
import { enhanceOpenModals, observeHostPage } from "../src/main";

function page(...fixtures: { name: string; open: boolean }[]): Document {
  const html = fixtures
    .map((f) => `<div class="modal${f.open ? " in" : ""}"><div class="modal-dialog large">${fixtureHtml(f.name)}</div></div>`)
    .join("");
  return new JSDOM(`<body>${html}</body>`).window.document;
}

/** The inner HTML of a fixture's `.modal-body`, to put into another body. */
const bodyHtml = (name: string): string => loadFixture(name).innerHTML;

const deps = { version: "1.0.0", search: async () => [], open: () => {} };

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
    expect(body.classList.contains("minc-isrc-mb")).toBe(true);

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
    expect(body.classList.contains("minc-isrc-mb")).toBe(false);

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
});
