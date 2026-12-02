import { loadFixture, mbHits } from "./helpers";
import { toReleaseHit } from "../src/musicbrainz";
import { enhanceModalBody, type UiDeps } from "../src/ui";
import type { MbReleaseHit } from "../src/types";

const hit = (name: string): MbReleaseHit => mbHits(name, toReleaseHit)[0];
/** A release with one 14-track CD: room for every ISRC of either disc of two-cd-duplicate. */
const oneCd14 = (): MbReleaseHit =>
  toReleaseHit({ id: "a3795c60-64d5-47b3-920b-702b89c481f8", title: "One CD", media: [{ format: "CD", "track-count": 14 }] });

const tick = () => new Promise((r) => setTimeout(r, 0));

function deps(overrides: Partial<UiDeps> = {}) {
  const opened: string[] = [];
  const d: UiDeps = {
    version: "1.0.0",
    search: async () => [],
    lookup: async () => {
      throw new Error("no lookup");
    },
    open: (url) => opened.push(url),
    ...overrides,
  };
  return { d, opened };
}

describe("enhanceModalBody", () => {
  it("adds the UI once", () => {
    const body = loadFixture("single-cd");
    const { d } = deps();
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(enhanceModalBody(body, d)).toBe(false);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
  });

  it("disables the button when there is no ISRC", () => {
    const body = loadFixture("music-list-empty-pos");
    enhanceModalBody(body, deps().d);
    const btn = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!;
    expect(btn.disabled).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toBe("No ISRC in this product");
  });

  it("returns false and adds nothing when the table is missing", () => {
    const body = loadFixture("single-cd");
    body.querySelector(".table_wrapper")!.remove();
    expect(enhanceModalBody(body, deps().d)).toBe(false);
    expect(body.querySelector(".minc-isrc-mb-ui")).toBeNull();
  });

  it("replaces the panel when the same body shows another product", () => {
    const body = loadFixture("single-cd");
    const { d } = deps();
    expect(enhanceModalBody(body, d)).toBe(true);
    const first = body.querySelector(".minc-isrc-mb-ui");
    const cell = Array.from(body.querySelectorAll(".detail_data .col-sm-3")).find((e) => e.textContent!.startsWith("品番："))!;
    cell.textContent = "品番：VPCC-99999 ";
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(body.querySelector(".minc-isrc-mb-ui")).not.toBe(first);
    expect(enhanceModalBody(body, d)).toBe(false);
  });

  it("opens MagicISRC with the single hit", async () => {
    const body = loadFixture("single-cd");
    const { d, opened } = deps({ search: async () => [hit("barcode-single-cd")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toContain("YOUTHFUL");
    const rows = body.querySelectorAll(".minc-isrc-mb-mapping tbody tr");
    expect(rows.length).toBe(1);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(opened).toHaveLength(1);
    const u = new URL(opened[0]);
    expect(u.searchParams.get("musicbrainzid")).toBe(hit("barcode-single-cd").mbid);
    expect(u.searchParams.get("isrc1-1")).toBe("JPVP01106901");
    expect(u.searchParams.get("isrc1-3")).toBe("JPVP01106903");
    expect(u.searchParams.get("edit-note")).toContain("VPCC-82301");
  });

  it("shows a picker for several hits and honors the choice", async () => {
    const body = loadFixture("two-cd-duplicate");
    const hits = mbHits("catno-multi", toReleaseHit);
    const { d, opened } = deps({ search: async () => hits });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const useButtons = body.querySelectorAll<HTMLButtonElement>(".minc-isrc-mb-picker .minc-isrc-mb-use");
    expect(useButtons.length).toBe(2);
    useButtons[1].click();
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain("JPTF02202404");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("musicbrainzid")).toBe(hits[1].mbid);
  });

  it("excludes the video disc by default and includes it when checked", async () => {
    const body = loadFixture("cd-bluray");
    const { d, opened } = deps({ search: async () => [hit("barcode-cd-bluray")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const boxes = body.querySelectorAll<HTMLInputElement>(".minc-isrc-mb-mapping input[type=checkbox]");
    expect(Array.from(boxes).map((b) => b.checked)).toEqual([true, false]);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.has("isrc2-1")).toBe(false);
    boxes[1].click();
    expect(boxes[1].checked).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[1]).searchParams.get("isrc2-1")).toBe("JPU981201583");
  });

  it("gives each mapping control a disc-specific name and makes the lookup message a status region", async () => {
    const body = loadFixture("cd-bluray");
    const { d } = deps({ search: async () => [hit("barcode-cd-bluray")] });
    enhanceModalBody(body, d);
    const status = body.querySelector(".minc-isrc-mb-status")!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const boxes = body.querySelectorAll(".minc-isrc-mb-mapping input[type=checkbox]");
    expect(Array.from(boxes).map((b) => b.getAttribute("aria-label"))).toEqual(["Include Disc 1", "Include Disc 2"]);
    const selects = body.querySelectorAll(".minc-isrc-mb-mapping select");
    expect(Array.from(selects).map((s) => s.getAttribute("aria-label"))).toEqual([
      "MusicBrainz medium for Disc 1",
      "MusicBrainz medium for Disc 2",
    ]);
  });

  it("warns and disables export while an included disc is mapped to a medium the release does not have", async () => {
    const body = loadFixture("single-cd");
    const h = toReleaseHit({ id: "x", title: "T", media: [null, { format: "CD", "track-count": 3 }] });
    const { d, opened } = deps({ search: async () => [h] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    const warnings = body.querySelector(".minc-isrc-mb-warnings")!;
    expect(warnings.textContent).toContain("Disc 1 is mapped to medium 1, which the MusicBrainz release does not have");
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);
    // The picker shows the stored medium, so what it shows is what export would use.
    const sel = body.querySelector<HTMLSelectElement>(".minc-isrc-mb-mapping select")!;
    expect(sel.value).toBe("1");
    expect(Array.from(sel.options).map((o) => [o.value, o.disabled])).toEqual([
      ["1", true],
      ["2", false],
    ]);

    sel.value = "2";
    sel.dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(warnings.textContent).not.toContain("does not have");
    expect(open.disabled).toBe(false);
    open.click();
    expect(new URL(opened[0]).searchParams.get("isrc2-1")).toBe("JPVP01106901");
  });

  it("lets the user change the medium", async () => {
    const body = loadFixture("cd-bluray");
    // Disc 1 keeps ISRCs on tracks 1 to 10 only, so they fit the 10-track medium 2.
    const isrcCells = body.querySelectorAll(".table_wrapper")[0].querySelectorAll("td[data-th='ISRC']");
    Array.from(isrcCells).slice(10).forEach((td) => (td.textContent = ""));
    const { d, opened } = deps({ search: async () => [hit("barcode-cd-bluray")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const selects = body.querySelectorAll<HTMLSelectElement>(".minc-isrc-mb-mapping select");
    expect(selects.length).toBe(2);
    selects[0].value = "2";
    selects[0].dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain("track count differs");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("isrc2-1")).toBe("JPU901601692");
  });

  it("blocks export while an exported ISRC's track is past the chosen medium's last track", async () => {
    const body = loadFixture("cd-bluray");
    const { d, opened } = deps({ search: async () => [hit("barcode-cd-bluray")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const select = body.querySelector<HTMLSelectElement>(".minc-isrc-mb-mapping select")!;
    select.value = "2";
    select.dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain(
      "Disc 1 has ISRCs for tracks 11, 12, 13, but medium 2 has 10 tracks",
    );
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);
  });

  it("offers the no-MBID path on zero hits and on failure", async () => {
    const body = loadFixture("single-cd");
    const { d, opened } = deps({ search: async () => [] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toBe("No MusicBrainz release found");
    expect(body.querySelector<HTMLAnchorElement>(".minc-isrc-mb-picker a")!.href).toContain("musicbrainz.org/search");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.has("musicbrainzid")).toBe(false);
    expect(new URL(opened[0]).searchParams.get("isrc1-2")).toBe("JPVP01106902");

    const body2 = loadFixture("single-cd");
    const d2 = deps({ search: async () => { throw new Error("HTTP 503"); } });
    enhanceModalBody(body2, d2.d);
    body2.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(body2.querySelector(".minc-isrc-mb-status")!.textContent).toBe("MusicBrainz lookup failed (HTTP 503). Try again.");
    expect(body2.querySelector(".minc-isrc-mb-nombid")).not.toBeNull();
  });

  it("unchecks a disc that overflows the chosen release's media, warns on collision, and disables export", async () => {
    const body = loadFixture("two-cd-duplicate");
    const { d, opened } = deps({ search: async () => [oneCd14()] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    const boxes = body.querySelectorAll<HTMLInputElement>(".minc-isrc-mb-mapping input[type=checkbox]");
    expect(Array.from(boxes).map((b) => b.checked)).toEqual([true, false]);
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).not.toContain("both mapped to medium");
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(false);

    boxes[1].checked = true;
    boxes[1].dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain("both mapped to medium 1");
    expect(open.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);

    boxes[1].checked = false;
    boxes[1].dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(open.disabled).toBe(false);
  });

  it("disables export for two discs on one medium whose ISRCs sit at different track positions", async () => {
    const body = loadFixture("two-cd-duplicate");
    const disc1 = body.querySelectorAll(".table_wrapper")[0];
    Array.from(disc1.querySelectorAll("td[data-th='ISRC']")).slice(0, 13).forEach((td) => (td.textContent = ""));
    const { d, opened } = deps({ search: async () => [oneCd14()] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    const box = body.querySelectorAll<HTMLInputElement>(".minc-isrc-mb-mapping input[type=checkbox]")[1];
    box.checked = true;
    box.dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain("both mapped to medium 1");
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);
  });

  it("builds the picker row description without double spaces when country and catalog numbers are missing", async () => {
    const body = loadFixture("two-cd-duplicate");
    const bare: MbReleaseHit = {
      mbid: "00000000-0000-0000-0000-000000000000",
      title: "Bare Release",
      artist: "Nobody",
      date: null,
      country: null,
      catalogNumbers: [],
      barcode: null,
      media: [{ position: 1, format: "CD", trackCount: 2 }],
    };
    const full = hit("barcode-single-cd");
    const { d } = deps({ search: async () => [bare, full] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const items = body.querySelectorAll<HTMLLIElement>(".minc-isrc-mb-picker .minc-isrc-mb-use");
    expect(items.length).toBe(2);
    const bareText = items[0].parentElement!.textContent!;
    expect(bareText).not.toMatch(/ {2}/);
    expect(bareText).not.toContain("— —");
    expect(bareText).toContain("Bare Release — Nobody — no date — CD 2");
    const fullText = items[1].parentElement!.textContent!;
    expect(fullText).not.toMatch(/ {2}/);
    expect(fullText).toContain(full.country!);
  });

  it("hides and clears the stale picker when searching again", async () => {
    const body = loadFixture("two-cd-duplicate");
    const hits = mbHits("catno-multi", toReleaseHit);
    const singleHit = hit("barcode-single-cd");
    let call = 0;
    let resolveSecond!: (v: MbReleaseHit[]) => void;
    const secondSearch = new Promise<MbReleaseHit[]>((r) => {
      resolveSecond = r;
    });
    const { d } = deps({
      search: async () => {
        call += 1;
        return call === 1 ? hits : secondSearch;
      },
    });
    enhanceModalBody(body, d);
    const submit = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!;

    submit.click();
    await tick();
    expect(body.querySelectorAll(".minc-isrc-mb-picker .minc-isrc-mb-use").length).toBe(2);

    submit.click();
    await tick();
    const picker = body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!;
    expect(picker.hidden).toBe(true);
    expect(picker.textContent).toBe("");
    expect(picker.querySelectorAll(".minc-isrc-mb-use").length).toBe(0);

    resolveSecond([singleHit]);
    await tick();
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toContain(singleHit.title);
    expect(body.querySelectorAll(".minc-isrc-mb-mapping tbody tr").length).toBe(2);
  });

  it("rebuilds the panel when a track cell changes and exports the new ISRC", async () => {
    const body = loadFixture("single-cd");
    const { d, opened } = deps({ search: async () => [hit("barcode-single-cd")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    body.querySelector('td[data-th="ISRC"]')!.textContent = " JPVP01106909 ";
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);

    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(opened).toHaveLength(1);
    expect(new URL(opened[0]).searchParams.get("isrc1-1")).toBe("JPVP01106909");
  });

  it("disables export while the track data is gone and rebuilds when it comes back", async () => {
    const body = loadFixture("single-cd");
    const { d, opened } = deps({ search: async () => [hit("barcode-single-cd")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    const wrapper = body.querySelector(".table_wrapper")!;
    const parent = wrapper.parentElement!;
    wrapper.remove();
    expect(enhanceModalBody(body, d)).toBe(false);
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);

    parent.appendChild(wrapper);
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(false);
  });

  it("adds the panel and warns when the track table lists fewer tracks than the product counts", async () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("table.cd-detail2-track-list tr:not(.header)")[2].remove();
    const { d, opened } = deps({ search: async () => [hit("barcode-single-cd")] });
    expect(enhanceModalBody(body, d)).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain(
      "MINC counts 3 tracks on Disc 1 but lists 2; only the listed tracks are exported",
    );
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(false);
    open.click();
    expect(opened).toHaveLength(1);
  });

  it("adds no panel while the first disc of a multi-disc release has no track table", () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelector("table.cd-detail2-track-list")!.remove();
    expect(enhanceModalBody(body, deps().d)).toBe(false);
    expect(body.querySelector(".minc-isrc-mb-ui")).toBeNull();
  });

  it("disables search and export while one disc's track table is gone, then exports by the right disc", async () => {
    const body = loadFixture("two-cd-dvd");
    const { d, opened } = deps();
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();

    const table = body.querySelector("table.cd-detail2-track-list")!;
    const parent = table.parentElement!;
    table.remove();
    expect(enhanceModalBody(body, d)).toBe(false);
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);

    parent.appendChild(table);
    expect(enhanceModalBody(body, d)).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    const u = new URL(opened[0]);
    expect(u.searchParams.get("isrc1-1")).toBe("JPTF02202401");
    expect(u.searchParams.get("isrc2-1")).toBe("JPTF02202501");
  });

  it("warns but still exports the shown discs when the set count is higher than the discs on the page", async () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".table_wrapper")[2].remove();
    const { d, opened } = deps();
    expect(enhanceModalBody(body, d)).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain(
      "the set count is 3 but MINC shows 2 disc(s); Disc 3 not exported",
    );
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(false);
    open.click();
    const u = new URL(opened[0]);
    expect(u.searchParams.get("isrc1-1")).toBe("JPTF02202401");
    expect(u.searchParams.get("isrc2-1")).toBe("JPTF02202501");
  });

  it("words the gap warning without a set count when MINC gives none", async () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".table_wrapper")[1].remove();
    Array.from(body.querySelectorAll(".detail_data .col-sm-3"))
      .find((e) => e.textContent!.startsWith("セット数："))!
      .remove();
    const { d } = deps();
    expect(enhanceModalBody(body, d)).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    const text = body.querySelector(".minc-isrc-mb-warnings")!.textContent!;
    expect(text).not.toContain("null");
    expect(text).toContain("Warning: MINC shows 2 disc(s), but the disc labels show more; Disc 2 not exported. Check the mapping.");
  });

  it.each([
    ["first", 0, "Disc 1", "isrc2-1", "JPTF02202501", "isrc1-1"],
    ["middle", 1, "Disc 2", "isrc1-1", "JPTF02202401", "isrc2-1"],
  ])("keeps the disc labels when the %s disc container is gone", async (_name, index, gone, key, isrc, absent) => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".table_wrapper")[index].remove();
    const { d, opened } = deps();
    expect(enhanceModalBody(body, d)).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain(
      `the set count is 3 but MINC shows 2 disc(s); ${gone} not exported`,
    );
    const rows = Array.from(body.querySelectorAll<HTMLElement>(".minc-isrc-mb-mapping tbody tr"));
    expect(rows.map((r) => r.dataset.disc)).toEqual([index === 0 ? "2" : "1"]);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    const u = new URL(opened[0]);
    expect(u.searchParams.get(key)).toBe(isrc);
    expect(u.searchParams.get(absent)).toBeNull();
  });

  it("blocks search while MINC does not show which disc is which", () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".disk_data")[0].remove();
    expect(enhanceModalBody(body, deps().d)).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toContain("MINC does not show which disc is which");
  });

  it("blocks search and export while a row with an ISRC has no readable track number, until it has one", async () => {
    const body = loadFixture("single-cd");
    const order = body.querySelectorAll("td[data-th='曲順']")[1];
    order.textContent = "loading";
    const { d, opened } = deps({ search: async () => [hit("barcode-single-cd")] });
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-use-release")!.disabled).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toBe(
      'MINC does not show the track number of Disc 1 row 2 (ISRC JPVP01106902, shows "loading"), so the ISRCs cannot be sent; ' +
        "wait for the page to load, or close and open the product again",
    );
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-open")!.hidden).toBe(true);
    expect(opened).toHaveLength(0);

    order.textContent = "2";
    expect(enhanceModalBody(body, d)).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("isrc1-2")).toBe("JPVP01106902");
  });

  it("adds the panel and explains the block when no row with an ISRC has a readable track number", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("td[data-th='曲順']").forEach((td) => (td.textContent = "loading"));
    expect(enhanceModalBody(body, deps().d)).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toBe(
      "MINC does not show the track number of " +
        'Disc 1 row 1 (ISRC JPVP01106901, shows "loading") and Disc 1 row 2 (ISRC JPVP01106902, shows "loading") and ' +
        'Disc 1 row 3 (ISRC JPVP01106903, shows "loading"), so the ISRCs cannot be sent; ' +
        "wait for the page to load, or close and open the product again",
    );
  });

  it("names every row without a readable track number", () => {
    const body = loadFixture("single-cd");
    const orders = body.querySelectorAll("td[data-th='曲順']");
    orders[0].textContent = "-1";
    orders[2].textContent = "";
    expect(enhanceModalBody(body, deps().d)).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toContain(
      'Disc 1 row 1 (ISRC JPVP01106901, shows "-1") and Disc 1 row 3 (ISRC JPVP01106903, shows nothing)',
    );
  });

  it("does not search or export when the panel is no longer in the open modal's body", async () => {
    const body = loadFixture("single-cd");
    let searches = 0;
    const { d, opened } = deps({
      search: async () => {
        searches += 1;
        return [hit("barcode-single-cd")];
      },
    });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(searches).toBe(1);

    // No observer runs here; the click handlers check the owner themselves.
    body.classList.remove("modal-body");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(opened).toHaveLength(0);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(searches).toBe(1);

    body.classList.add("modal-body");
    body.closest(".modal")!.classList.remove("in");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(opened).toHaveLength(0);
  });

  it("aborts the running search when its panel is replaced or goes stale", () => {
    const body = loadFixture("single-cd");
    const signals: AbortSignal[] = [];
    const { d } = deps({
      search: (_release, signal) => {
        signals.push(signal);
        return new Promise<MbReleaseHit[]>(() => {});
      },
    });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    body.querySelector('td[data-th="ISRC"]')!.textContent = " JPVP01106909 ";
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);

    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    expect(signals[1].aborted).toBe(false);
    body.querySelector(".table_wrapper")!.remove();
    expect(enhanceModalBody(body, d)).toBe(false);
    expect(signals[1].aborted).toBe(true);
  });

  it("aborts the running search when MINC replaces the body's contents with the panel in them", () => {
    const body = loadFixture("single-cd");
    const html = body.innerHTML;
    const signals: AbortSignal[] = [];
    const { d } = deps({
      search: (_release, signal) => {
        signals.push(signal);
        return new Promise<MbReleaseHit[]>(() => {});
      },
    });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    body.innerHTML = html;
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(signals[0].aborted).toBe(true);
  });

  it("drops a search result that arrives after the panel went stale", async () => {
    const body = loadFixture("single-cd");
    let resolve!: (v: MbReleaseHit[]) => void;
    const { d } = deps({ search: () => new Promise<MbReleaseHit[]>((r) => (resolve = r)) });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    body.querySelector(".table_wrapper")!.remove();
    expect(enhanceModalBody(body, d)).toBe(false);

    resolve(mbHits("catno-multi", toReleaseHit));
    await tick();
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!.hidden).toBe(true);
    expect(body.querySelectorAll(".minc-isrc-mb-use").length).toBe(0);
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-mapping")!.hidden).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toBe("MINC is reloading the track list, wait for it");
  });

  it("drops a search result that arrives after the panel was replaced", async () => {
    const body = loadFixture("single-cd");
    let resolve!: (v: MbReleaseHit[]) => void;
    const { d } = deps({ search: () => new Promise<MbReleaseHit[]>((r) => (resolve = r)) });
    enhanceModalBody(body, d);
    const old = body.querySelector(".minc-isrc-mb-ui")!;
    old.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    body.querySelector('td[data-th="ISRC"]')!.textContent = " JPVP01106909 ";
    expect(enhanceModalBody(body, d)).toBe(true);

    resolve([hit("barcode-single-cd")]);
    await tick();
    expect(old.isConnected).toBe(false);
    expect(old.querySelector<HTMLElement>(".minc-isrc-mb-mapping")!.hidden).toBe(true);
    expect(old.querySelector(".minc-isrc-mb-status")!.textContent).toBe("Searching MusicBrainz...");
  });

  it("exports the mapping the user chose, not values set on the controls without a change", async () => {
    const body = loadFixture("cd-bluray");
    const { d, opened } = deps({ search: async () => [hit("barcode-cd-bluray")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const boxes = body.querySelectorAll<HTMLInputElement>(".minc-isrc-mb-mapping input[type=checkbox]");
    boxes[1].checked = true;
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.has("isrc2-1")).toBe(false);
  });
  it("offers the no-MBID path instead of auto-selecting a sole release with no usable media", async () => {
    const body = loadFixture("single-cd");
    const h = toReleaseHit({ id: "x", title: "Empty Release", media: [] });
    const { d, opened } = deps({ search: async () => [h] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toContain("no usable media");
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!.hidden).toBe(false);
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-mapping")!.hidden).toBe(true);
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.hidden).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);

    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    expect(open.hidden).toBe(false);
    expect(open.disabled).toBe(false);
    open.click();
    expect(opened).toHaveLength(1);
    const u = new URL(opened[0]);
    expect(u.searchParams.has("musicbrainzid")).toBe(false);
    expect(u.searchParams.get("isrc1-1")).toBe("JPVP01106901");
  });

  it("offers only the releases with usable media when the search returns a mixed list", async () => {
    const body = loadFixture("two-cd-duplicate");
    const usable = mbHits("catno-multi", toReleaseHit);
    const empty = toReleaseHit({ id: "x", title: "Empty Release", media: [] });
    const { d, opened } = deps({ search: async () => [usable[0], empty, usable[1]] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    const picker = body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!;
    expect(picker.hidden).toBe(false);
    expect(picker.textContent).not.toContain("Empty Release");
    const useButtons = picker.querySelectorAll<HTMLButtonElement>(".minc-isrc-mb-use");
    expect(useButtons.length).toBe(2);
    const status = body.querySelector(".minc-isrc-mb-status")!.textContent!;
    expect(status).toContain("2 MusicBrainz releases found");
    expect(status).toContain("1 without usable media");
    useButtons[1].click();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("musicbrainzid")).toBe(usable[1].mbid);
  });

  it("skips a search hit whose only medium has no tracks", async () => {
    const body = loadFixture("single-cd");
    const usable = hit("barcode-single-cd");
    const zero = toReleaseHit({ id: "z", title: "Zero Release", media: [{ format: "CD", "track-count": 0 }] });
    const { d, opened } = deps({ search: async () => [zero, usable] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const status = body.querySelector(".minc-isrc-mb-status")!.textContent!;
    expect(status).toContain("YOUTHFUL");
    expect(status).toContain("1 without usable media");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("musicbrainzid")).toBe(usable.mbid);
  });

  it("selects the sole usable release and says which releases it skipped", async () => {
    const body = loadFixture("single-cd");
    const usable = hit("barcode-single-cd");
    const empty = toReleaseHit({ id: "x", title: "Empty Release", media: [] });
    const { d, opened } = deps({ search: async () => [empty, usable] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!.hidden).toBe(true);
    const status = body.querySelector(".minc-isrc-mb-status")!.textContent!;
    expect(status).toContain("YOUTHFUL");
    expect(status).toContain("1 without usable media");
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("musicbrainzid")).toBe(usable.mbid);
  });

  it("goes to the no-MBID path and names every release when no hit has usable media", async () => {
    const body = loadFixture("single-cd");
    const a = toReleaseHit({ id: "a", title: "Empty A", media: [] });
    const b = toReleaseHit({ id: "b", title: "Empty B", media: [] });
    const { d } = deps({ search: async () => [a, b] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();

    const status = body.querySelector(".minc-isrc-mb-status")!.textContent!;
    expect(status).toContain("Empty A");
    expect(status).toContain("Empty B");
    expect(status).toContain("no usable media");
    const picker = body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!;
    expect(picker.hidden).toBe(false);
    expect(picker.querySelectorAll(".minc-isrc-mb-use").length).toBe(0);
    expect(picker.querySelector(".minc-isrc-mb-nombid") === null).toBe(false);
    expect(picker.querySelector("a") === null).toBe(false);
  });

  it("blocks export and explains why when every disc is excluded", async () => {
    const body = loadFixture("cd-bluray");
    const { d, opened } = deps({ search: async () => [hit("barcode-cd-bluray")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(false);
    const boxes = body.querySelectorAll<HTMLInputElement>(".minc-isrc-mb-mapping input[type=checkbox]");
    for (const b of Array.from(boxes)) {
      b.checked = false;
      b.dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    }
    expect(open.disabled).toBe(true);
    expect(body.querySelector(".minc-isrc-mb-warnings")!.textContent).toContain("No disc is included");
    open.disabled = false;
    open.click();
    expect(opened).toHaveLength(0);
    expect(body.querySelector(".minc-isrc-mb-status")!.textContent).toContain("No ISRCs to export");

    boxes[0].checked = true;
    boxes[0].dispatchEvent(new (body.ownerDocument.defaultView as Window & typeof globalThis).Event("change"));
    expect(open.disabled).toBe(false);
  });
});

describe("the release box", () => {
  const MBID = "a3795c60-64d5-47b3-920b-702b89c481f8";
  const URL_TEXT = `https://musicbrainz.org/release/${MBID}`;

  type Win = Window & typeof globalThis;
  const ref = (body: Element) => body.querySelector<HTMLInputElement>(".minc-isrc-mb-ref")!;
  const useButton = (body: Element) => body.querySelector<HTMLButtonElement>(".minc-isrc-mb-use-release")!;
  const statusText = (body: Element) => body.querySelector(".minc-isrc-mb-status")!.textContent;
  const enter = (body: Element, init: KeyboardEventInit = {}) => {
    const view = body.ownerDocument.defaultView as Win;
    const e = new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
    ref(body).dispatchEvent(e);
    return e;
  };

  const selectedText = (body: Element) => {
    const s = body.querySelector<HTMLElement>(".minc-isrc-mb-selected")!;
    return s.hidden ? null : s.textContent;
  };

  it("keeps showing the selected release, apart from the status, when a pasted reference is not valid", async () => {
    const body = loadFixture("single-cd");
    const chosen = hit("barcode-single-cd");
    const { d, opened } = deps({ search: async () => [chosen] });
    enhanceModalBody(body, d);
    expect(selectedText(body)).toBeNull();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(selectedText(body)).toBe(`Selected: ${chosen.title} (${chosen.mbid})`);

    ref(body).value = "not a release";
    useButton(body).click();
    await tick();
    expect(statusText(body)).toBe("Not a MusicBrainz release URL or MBID");
    expect(selectedText(body)).toBe(`Selected: ${chosen.title} (${chosen.mbid})`);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("musicbrainzid")).toBe(chosen.mbid);
  });

  it("hides the selected release with the export button while a lookup runs and after it fails", async () => {
    const body = loadFixture("single-cd");
    const { d } = deps({ search: async () => [hit("barcode-single-cd")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    ref(body).value = MBID;
    useButton(body).click();
    expect(selectedText(body)).toBeNull();
    await tick();
    expect(statusText(body)).toContain("MusicBrainz lookup failed");
    expect(selectedText(body)).toBeNull();
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-open")!.hidden).toBe(true);
  });

  it("does not export the earlier release while a lookup runs or after it fails, even from the hidden button", async () => {
    const body = loadFixture("single-cd");
    const { d, opened } = deps({ search: async () => [hit("barcode-single-cd")] });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    const open = body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!;
    expect(open.disabled).toBe(false);
    ref(body).value = MBID;
    useButton(body).click();
    expect(open.disabled).toBe(true);
    open.click();
    await tick();
    expect(statusText(body)).toContain("MusicBrainz lookup failed");
    expect(open.hidden).toBe(true);
    expect(open.disabled).toBe(true);
    open.click();
    expect(opened).toHaveLength(0);

    // A search that finds nothing leaves no release to export either.
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    expect(open.disabled).toBe(false);
    d.search = async () => [];
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    expect(statusText(body)).toBe("No MusicBrainz release found");
    open.click();
    expect(opened).toHaveLength(0);
  });

  it("says when export goes without a release", async () => {
    const body = loadFixture("single-cd");
    const { d } = deps();
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    await tick();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    expect(selectedText(body)).toBe("Selected: no MusicBrainz release; paste the release in MagicISRC");
  });

  it("has a named text box and a Use release button next to the Submit button", () => {
    const body = loadFixture("single-cd");
    enhanceModalBody(body, deps().d);
    expect(ref(body).getAttribute("aria-label")).toBe("MusicBrainz release URL or MBID");
    expect(ref(body).placeholder).toContain("MusicBrainz release URL or MBID");
    const submit = body.querySelector(".minc-isrc-mb-submit")!;
    expect(submit.nextElementSibling === ref(body)).toBe(true);
    expect(ref(body).nextElementSibling === useButton(body)).toBe(true);
  });

  it("looks up the release that a URL names and goes to the mapping", async () => {
    const body = loadFixture("single-cd");
    const looked: string[] = [];
    const { d, opened } = deps({
      search: async () => {
        throw new Error("no search");
      },
      lookup: async (mbid) => {
        looked.push(mbid);
        return hit("barcode-single-cd");
      },
    });
    enhanceModalBody(body, d);
    ref(body).value = ` https://beta.musicbrainz.org/release/${MBID.toUpperCase()}/edit `;
    useButton(body).click();
    expect(statusText(body)).toBe("Looking up MusicBrainz release...");
    expect(useButton(body).disabled).toBe(true);
    expect(body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.disabled).toBe(true);
    await tick();
    expect(looked).toEqual([MBID]);
    expect(statusText(body)).toContain("YOUTHFUL");
    expect(useButton(body).disabled).toBe(false);
    expect(body.querySelectorAll(".minc-isrc-mb-mapping tbody tr").length).toBe(1);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.get("musicbrainzid")).toBe(MBID);
  });

  it("says so and sends nothing for text that is not a release URL or MBID", async () => {
    const body = loadFixture("single-cd");
    let lookups = 0;
    const { d } = deps({
      lookup: async () => {
        lookups += 1;
        return hit("barcode-single-cd");
      },
    });
    enhanceModalBody(body, d);
    ref(body).value = `https://musicbrainz.org/work/${MBID}`;
    useButton(body).click();
    await tick();
    expect(lookups).toBe(0);
    expect(statusText(body)).toBe("Not a MusicBrainz release URL or MBID");
    expect(useButton(body).disabled).toBe(false);
  });

  it("looks up on Enter, but not while an input method composes", async () => {
    const body = loadFixture("single-cd");
    let lookups = 0;
    const { d } = deps({
      lookup: async () => {
        lookups += 1;
        return hit("barcode-single-cd");
      },
    });
    enhanceModalBody(body, d);
    ref(body).value = MBID;
    const composing = enter(body, { isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    await tick();
    expect(lookups).toBe(0);
    const e = enter(body);
    expect(e.defaultPrevented).toBe(true);
    await tick();
    expect(lookups).toBe(1);
    expect(statusText(body)).toContain("YOUTHFUL");
  });

  it.each([
    ["no tracks", { format: "CD", "track-count": 0 }],
    ["an unknown track count", { format: "CD" }],
  ])("does not select a looked-up release whose only medium has %s", async (_name, medium) => {
    const body = loadFixture("single-cd");
    const zero = toReleaseHit({ id: MBID, title: "Zero Release", media: [medium] });
    const { d } = deps({ lookup: async () => zero });
    enhanceModalBody(body, d);
    ref(body).value = MBID;
    useButton(body).click();
    await tick();
    expect(statusText(body)).toContain("Release Zero Release has no usable media on MusicBrainz");
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-mapping")!.hidden).toBe(true);
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-open")!.hidden).toBe(true);
  });

  it("offers the no-MBID path for a release without usable media", async () => {
    const body = loadFixture("single-cd");
    const empty = toReleaseHit({ id: MBID, title: "Empty Release", media: [] });
    const { d, opened } = deps({ lookup: async () => empty });
    enhanceModalBody(body, d);
    ref(body).value = MBID;
    useButton(body).click();
    await tick();
    expect(statusText(body)).toContain("Release Empty Release has no usable media on MusicBrainz");
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-mapping")!.hidden).toBe(true);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-nombid")!.click();
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-open")!.click();
    expect(new URL(opened[0]).searchParams.has("musicbrainzid")).toBe(false);
  });

  it("shows a failed lookup and offers the no-MBID path", async () => {
    const body = loadFixture("single-cd");
    const { d } = deps({
      lookup: async () => {
        throw new Error("no MusicBrainz release has this MBID");
      },
    });
    enhanceModalBody(body, d);
    ref(body).value = MBID;
    useButton(body).click();
    await tick();
    expect(statusText(body)).toBe("MusicBrainz lookup failed (no MusicBrainz release has this MBID). Try again.");
    expect(body.querySelector(".minc-isrc-mb-nombid")).not.toBeNull();
    expect(useButton(body).disabled).toBe(false);
  });

  it("is disabled when the product has no ISRC", () => {
    const body = loadFixture("music-list-empty-pos");
    enhanceModalBody(body, deps().d);
    expect(useButton(body).disabled).toBe(true);
    expect(ref(body).disabled).toBe(true);
  });

  it("drops a result that arrives after the panel went stale, and does not look up on a stale panel", async () => {
    const body = loadFixture("single-cd");
    let resolve!: (v: MbReleaseHit) => void;
    const signals: AbortSignal[] = [];
    const { d } = deps({
      lookup: (_mbid, signal) => {
        signals.push(signal);
        return new Promise<MbReleaseHit>((r) => (resolve = r));
      },
    });
    enhanceModalBody(body, d);
    ref(body).value = MBID;
    useButton(body).click();
    body.querySelector(".table_wrapper")!.remove();
    expect(enhanceModalBody(body, d)).toBe(false);
    expect(signals[0].aborted).toBe(true);
    expect(useButton(body).disabled).toBe(true);
    resolve(hit("barcode-single-cd"));
    await tick();
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-mapping")!.hidden).toBe(true);
    expect(statusText(body)).toBe("MINC is reloading the track list, wait for it");

    enter(body);
    await tick();
    expect(signals).toHaveLength(1);
  });

  it("does not look up when the panel is out of the open modal", async () => {
    const body = loadFixture("single-cd");
    let lookups = 0;
    const { d } = deps({
      lookup: async () => {
        lookups += 1;
        return hit("barcode-single-cd");
      },
    });
    enhanceModalBody(body, d);
    body.closest(".modal")!.classList.remove("in");
    ref(body).value = MBID;
    useButton(body).click();
    enter(body);
    await tick();
    expect(lookups).toBe(0);
  });

  it("aborts a running search for a lookup, and the search result does not show", async () => {
    const body = loadFixture("two-cd-duplicate");
    let resolveSearch!: (v: MbReleaseHit[]) => void;
    let searchSignal!: AbortSignal;
    let resolveLookup!: (v: MbReleaseHit) => void;
    const { d } = deps({
      search: (_release, signal) => {
        searchSignal = signal;
        return new Promise<MbReleaseHit[]>((r) => (resolveSearch = r));
      },
      lookup: () => new Promise<MbReleaseHit>((r) => (resolveLookup = r)),
    });
    enhanceModalBody(body, d);
    body.querySelector<HTMLButtonElement>(".minc-isrc-mb-submit")!.click();
    ref(body).value = URL_TEXT;
    enter(body);
    expect(searchSignal.aborted).toBe(true);
    expect(statusText(body)).toBe("Looking up MusicBrainz release...");

    resolveSearch(mbHits("catno-multi", toReleaseHit));
    await tick();
    expect(body.querySelector<HTMLElement>(".minc-isrc-mb-picker")!.hidden).toBe(true);
    expect(statusText(body)).toBe("Looking up MusicBrainz release...");
    expect(useButton(body).disabled).toBe(true);

    resolveLookup(oneCd14());
    await tick();
    expect(statusText(body)).toContain("One CD");
    expect(useButton(body).disabled).toBe(false);
  });

  it("aborts a running lookup when its panel is replaced", () => {
    const body = loadFixture("single-cd");
    const signals: AbortSignal[] = [];
    const { d } = deps({
      lookup: (_mbid, signal) => {
        signals.push(signal);
        return new Promise<MbReleaseHit>(() => {});
      },
    });
    enhanceModalBody(body, d);
    ref(body).value = MBID;
    useButton(body).click();
    body.querySelector('td[data-th="ISRC"]')!.textContent = " JPVP01106909 ";
    expect(enhanceModalBody(body, d)).toBe(true);
    expect(signals[0].aborted).toBe(true);
  });
});
