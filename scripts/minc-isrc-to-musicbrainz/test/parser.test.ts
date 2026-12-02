import { loadFixture } from "./helpers";
import { parseProductModal, isValidIsrc } from "../src/parser";

describe("isValidIsrc", () => {
  it("accepts a normal ISRC", () => expect(isValidIsrc("JPVP01106901")).toBe(true));
  it("rejects dash, blank, and short codes", () => {
    expect(isValidIsrc("-")).toBe(false);
    expect(isValidIsrc("")).toBe(false);
    expect(isValidIsrc("JPVP0110690")).toBe(false);
  });
});

describe("parseProductModal", () => {
  it("parses a single CD", () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    expect(r.title).toBe("YOUTHFUL");
    expect(r.catalogNumber).toBe("VPCC-82301");
    expect(r.barcode).toBe("4988021823012");
    expect(r.discCount).toBe(1);
    expect(r.trackCount).toBe(3);
    expect(r.discs).toHaveLength(1);
    expect(r.discs[0]).toMatchObject({ position: 1, format: "CD", kind: "audio" });
    expect(r.discs[0].tracks).toEqual([
      { position: 1, title: "YOUTHFUL", isrc: "JPVP01106901" },
      { position: 2, title: "YOUTHFUL ～from Studio Yamato～", isrc: "JPVP01106902" },
      { position: 3, title: "Same love, Different heart", isrc: "JPVP01106903" },
    ]);
  });

  it("parses 2CD+DVD with formats and a null ISRC on the DVD", () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    expect(r.catalogNumber).toBe("TFCC-86851/3");
    expect(r.barcode).toBe("4988061868516");
    expect(r.discCount).toBe(3);
    expect(r.trackCount).toBe(27);
    expect(r.discs.map((d) => [d.position, d.format, d.kind, d.tracks.length])).toEqual([
      [1, "CD12cm", "audio", 14],
      [2, "CD12cm", "audio", 13],
      [3, "DVD12cm", "video", 1],
    ]);
    // Nothing reads a disc's own catalog number, so the parsed data, which decides when the panel is
    // rebuilt, leaves it out.
    expect(r.discs.every((d) => Object.keys(d).join() === "position,format,kind,tracks")).toBe(true);
    expect(r.discs[2].tracks[0].isrc).toBeNull();
    expect(r.discs[2].tracks[0].title).toBe("『Mr.Children -THEN-』 TALK ＆ DOCUMENTARY");
  });

  it("parses a Blu-ray disc with video ISRCs", () => {
    const r = parseProductModal(loadFixture("cd-bluray"))!;
    expect(r.discs[1].format).toBe("Blu-rayDisc Video");
    expect(r.discs[1].kind).toBe("video");
    expect(r.discs[1].tracks[0].isrc).toBe("JPU981201583");
    expect(r.discs[1].tracks).toHaveLength(10);
  });

  it("parses thirteen discs including collapsed tables", () => {
    const r = parseProductModal(loadFixture("thirteen-discs"))!;
    expect(r.discs).toHaveLength(13);
    expect(r.discs.reduce((n, d) => n + d.tracks.length, 0)).toBe(134);
    expect(r.discs[12].kind).toBe("video");
    expect(r.discs[12].tracks.every((t) => t.isrc === null)).toBe(true);
    expect(r.discs[3].tracks.map((t) => t.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("handles an empty POS and all-dash ISRCs on the music list modal", () => {
    const r = parseProductModal(loadFixture("music-list-empty-pos"))!;
    expect(r.title).toBe("TODAY");
    expect(r.catalogNumber).toBe("RRCX 21017");
    expect(r.barcode).toBeNull();
    expect(r.discs[0].tracks).toHaveLength(11);
    expect(r.discs[0].tracks.every((t) => t.isrc === null)).toBe(true);
  });

  it("keeps disc positions and lists the missing disc when a disc's track table is gone", () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelector("table.cd-detail2-track-list")!.remove();
    const r = parseProductModal(body)!;
    expect(r.discs.map((d) => d.position)).toEqual([2, 3]);
    expect(r.discs[0].tracks[0].isrc).toBe("JPTF02202501");
    expect(r.missingDiscs).toEqual([1]);
  });

  it("lists a disc as missing when its table has no track rows but its disc data counts tracks", () => {
    const body = loadFixture("two-cd-dvd");
    const table = body.querySelectorAll("table.cd-detail2-track-list")[1];
    table.querySelectorAll("tr:not(.header)").forEach((tr) => tr.remove());
    const r = parseProductModal(body)!;
    expect(r.discs.map((d) => d.position)).toEqual([1, 3]);
    expect(r.missingDiscs).toEqual([2]);
  });

  it("keeps a disc whose table has fewer track rows than its disc data counts, and lists it as short", () => {
    const body = loadFixture("two-cd-dvd");
    const table = body.querySelectorAll("table.cd-detail2-track-list")[1];
    const rows = Array.from(table.querySelectorAll("tr:not(.header)"));
    rows.slice(5).forEach((tr) => tr.remove());
    const r = parseProductModal(body)!;
    expect(r.discs.map((d) => d.position)).toEqual([1, 2, 3]);
    expect(r.missingDiscs).toEqual([]);
    expect(r.shortDiscs).toEqual([{ position: 2, listed: 5, counted: rows.length }]);
  });

  it("keeps the only disc when its table lists fewer tracks than the product counts (VTCL-60021)", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("table.cd-detail2-track-list tr:not(.header)")[2].remove();
    const r = parseProductModal(body)!;
    expect(r.missingDiscs).toEqual([]);
    expect(r.discs[0].tracks).toHaveLength(2);
    expect(r.shortDiscs).toEqual([{ position: 1, listed: 2, counted: 3 }]);
  });

  it("uses the product track count for the only disc when its disc data has no count yet", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("table.cd-detail2-track-list tr:not(.header)")[2].remove();
    const shell = body.ownerDocument.createElement("div");
    shell.className = "disk_data";
    body.querySelector(".table_wrapper")!.prepend(shell);
    expect(parseProductModal(body)!.shortDiscs).toEqual([{ position: 1, listed: 2, counted: 3 }]);
  });

  it("keeps a declared count of 0 on the only disc apart from a missing count", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("table.cd-detail2-track-list tr:not(.header)")[2].remove();
    const data = body.ownerDocument.createElement("div");
    data.className = "disk_data";
    data.textContent = "[Disc1] 形態：ＤＶＤ 収録曲数：0";
    body.querySelector(".table_wrapper")!.prepend(data);
    const r = parseProductModal(body)!;
    expect(r.missingDiscs).toEqual([]);
    expect(r.discs[0].tracks).toHaveLength(2);
  });

  it("lists a row that has an ISRC but no readable track number, and keeps the other tracks", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("td[data-th='曲順']")[1].textContent = "loading";
    const r = parseProductModal(body)!;
    expect(r.discs[0].tracks.map((t) => t.position)).toEqual([1, 3]);
    expect(r.unreadableTracks).toEqual([{ disc: 1, row: 2, isrc: "JPVP01106902", text: "loading" }]);
    expect(parseProductModal(loadFixture("single-cd"))!.unreadableTracks).toEqual([]);
  });

  it.each(["-2", "0", "2a", "1.5", "9007199254740992", "1000000000000000000000"])("does not read %s as a track number", (order) => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("td[data-th='曲順']")[1].textContent = order;
    const r = parseProductModal(body)!;
    expect(r.discs[0].tracks.map((t) => t.position)).toEqual([1, 3]);
    expect(r.unreadableTracks).toEqual([{ disc: 1, row: 2, isrc: "JPVP01106902", text: order }]);
  });

  it("skips a row without ISRC and without a readable track number, as before", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("td[data-th='ISRC']")[1].textContent = "-";
    body.querySelectorAll("td[data-th='曲順']")[1].textContent = "";
    const r = parseProductModal(body)!;
    expect(r.discs[0].tracks.map((t) => t.position)).toEqual([1, 3]);
    expect(r.unreadableTracks).toEqual([]);
  });

  it("counts a track row with a blank ISRC toward the declared track count", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("td[data-th='ISRC']")[1].textContent = "";
    const r = parseProductModal(body)!;
    expect(r.missingDiscs).toEqual([]);
    expect(r.discs[0].tracks.map((t) => t.isrc)).toEqual(["JPVP01106901", null, "JPVP01106903"]);
  });

  it("does not compare a video disc whose disc data counts no tracks with its rows", () => {
    expect(parseProductModal(loadFixture("cd-bluray"))!.missingDiscs).toEqual([]);
    expect(parseProductModal(loadFixture("two-cd-dvd"))!.missingDiscs).toEqual([]);
    expect(parseProductModal(loadFixture("thirteen-discs"))!.missingDiscs).toEqual([]);
    expect(parseProductModal(loadFixture("music-list-empty-pos"))!.missingDiscs).toEqual([]);
    expect(parseProductModal(loadFixture("two-cd-duplicate"))!.missingDiscs).toEqual([]);
  });

  it("lists a disc as missing when its table has rows that give no tracks", () => {
    const body = loadFixture("music-list-empty-pos");
    body.querySelectorAll("td[data-th='曲順']").forEach((td) => (td.textContent = ""));
    expect(parseProductModal(body)).toBeNull();
  });

  it("keeps the rows with an ISRC but no readable track number when no row of the disc has one", () => {
    const body = loadFixture("single-cd");
    body.querySelectorAll("td[data-th='曲順']").forEach((td) => (td.textContent = "loading"));
    const r = parseProductModal(body)!;
    expect(r).not.toBeNull();
    expect(r.missingDiscs).toEqual([]);
    expect(r.discs.map((d) => d.position)).toEqual([1]);
    expect(r.discs[0].tracks).toEqual([]);
    expect(r.unreadableTracks).toEqual([
      { disc: 1, row: 1, isrc: "JPVP01106901", text: "loading" },
      { disc: 1, row: 2, isrc: "JPVP01106902", text: "loading" },
      { disc: 1, row: 3, isrc: "JPVP01106903", text: "loading" },
    ]);
  });

  it("keeps a disc with no tracks when its disc data counts none and its table has no rows", () => {
    const body = loadFixture("two-cd-dvd");
    const table = body.querySelectorAll("table.cd-detail2-track-list")[2];
    table.querySelectorAll("tr:not(.header)").forEach((tr) => tr.remove());
    const r = parseProductModal(body)!;
    expect(r.discs.map((d) => d.position)).toEqual([1, 2, 3]);
    expect(r.discs[2].tracks).toEqual([]);
    expect(r.missingDiscs).toEqual([]);
  });

  it("lists the discs that the set count expects but the page does not show, apart from missing discs", () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".table_wrapper")[2].remove();
    const r = parseProductModal(body)!;
    expect(r.discs.map((d) => d.position)).toEqual([1, 2]);
    expect(r.missingDiscs).toEqual([]);
    expect(r.unshownDiscs).toEqual([3]);
    expect(parseProductModal(loadFixture("two-cd-dvd"))!.unshownDiscs).toEqual([]);
  });

  it.each([
    [0, [2, 3], [1]],
    [1, [1, 3], [2]],
  ])("keeps the labeled positions when disc container %i is gone", (index, shown, unshown) => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".table_wrapper")[index].remove();
    const r = parseProductModal(body)!;
    expect(r.discs.map((d) => d.position)).toEqual(shown);
    expect(r.discs.find((d) => d.position === 3)!.kind).toBe("video");
    expect(r.missingDiscs).toEqual([]);
    expect(r.unshownDiscs).toEqual(unshown);
    expect(r.positionsUnknown).toBe(false);
  });

  it("knows the positions of every fixture", () => {
    for (const name of ["single-cd", "music-list-empty-pos", "cd-bluray", "two-cd-dvd", "thirteen-discs", "two-cd-duplicate"]) {
      expect(parseProductModal(loadFixture(name))!.positionsUnknown).toBe(false);
    }
  });

  it("does not know the positions when one disc has no label", () => {
    const body = loadFixture("two-cd-dvd");
    body.querySelectorAll(".disk_data")[1].remove();
    const r = parseProductModal(body)!;
    expect(r.positionsUnknown).toBe(true);
    expect(r.unshownDiscs).toEqual([]);
  });

  it("does not know the positions when two discs have the same label", () => {
    const body = loadFixture("two-cd-dvd");
    const data = body.querySelectorAll(".disk_data .col-sm-2")[2];
    data.innerHTML = data.innerHTML.replace("[Disc2]", "[Disc1]");
    expect(parseProductModal(body)!.positionsUnknown).toBe(true);
  });

  it("does not know the positions when a label is higher than the set count", () => {
    const body = loadFixture("cd-bluray");
    const data = body.querySelectorAll(".disk_data .col-sm-2")[2];
    data.innerHTML = data.innerHTML.replace("[Disc2]", "[Disc3]");
    expect(parseProductModal(body)!.positionsUnknown).toBe(true);
  });

  it("does not know the positions when a label is too high to be a disc, and lists no unshown discs", () => {
    const body = loadFixture("cd-bluray");
    const cell = Array.from(body.querySelectorAll(".detail_data .col-sm-3")).find((e) => e.textContent!.startsWith("セット数："))!;
    cell.textContent = "セット数：";
    const data = body.querySelectorAll(".disk_data .col-sm-2")[2];
    data.innerHTML = data.innerHTML.replace("[Disc2]", "[Disc1000000000000000]");
    const r = parseProductModal(body)!;
    expect(r.positionsUnknown).toBe(true);
    expect(r.unshownDiscs).toEqual([]);
  });

  it("does not know the positions when the set count is too high to be a disc, and lists no unshown discs", () => {
    const body = loadFixture("cd-bluray");
    const cell = Array.from(body.querySelectorAll(".detail_data .col-sm-3")).find((e) => e.textContent!.startsWith("セット数："))!;
    cell.textContent = "セット数：1000000000000000";
    const r = parseProductModal(body)!;
    expect(r.positionsUnknown).toBe(true);
    expect(r.unshownDiscs).toEqual([]);
  });

  it("does not know the positions of unlabeled discs that are fewer than the set count", () => {
    const body = loadFixture("single-cd");
    const cell = Array.from(body.querySelectorAll(".detail_data .col-sm-3")).find((e) => e.textContent!.startsWith("セット数："))!;
    cell.textContent = "セット数：2";
    const r = parseProductModal(body)!;
    expect(r.positionsUnknown).toBe(true);
    expect(r.unshownDiscs).toEqual([]);
  });

  it("returns null when the track table is missing", () => {
    const body = loadFixture("single-cd");
    body.querySelector(".table_wrapper")!.remove();
    expect(parseProductModal(body)).toBeNull();
  });

  it("returns null when detail_data is missing", () => {
    const body = loadFixture("single-cd");
    body.querySelector(".detail_data")!.remove();
    expect(parseProductModal(body)).toBeNull();
  });

  it("leaves the script's own panel out of the header fields", () => {
    const body = loadFixture("single-cd");
    const detail = body.querySelector(".detail_data")!;
    detail.appendChild(detail.querySelector(".col-sm-3")!); // move 品番 last so it runs to the end of the header
    const before = parseProductModal(body);
    expect(before!.catalogNumber).toBe("VPCC-82301");
    const ui = body.ownerDocument.createElement("div");
    ui.className = "minc-isrc-mb-ui";
    ui.textContent = "Release: YOUTHFUL (2011-11-30)";
    detail.appendChild(ui);
    expect(parseProductModal(body)).toEqual(before);
  });
});
