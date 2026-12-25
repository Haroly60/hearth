import { expect, it } from "vitest";

import { arrange, regroup } from "./favorder";

const rank = (t: string) => ["artist", "album", "playlist"].indexOf(t);
const row = (id: string) => ({ id, type: id.split(":")[0] });
const ids = (l: { id: string }[]) => l.map((i) => i.id).join(" ");

it("groups before anything is dragged, then the order by hand", () => {
  const items = ["playlist:p", "artist:a", "artist:b", "album:x"].map(row);
  expect(ids(arrange(items, [], rank))).toBe("artist:a artist:b album:x playlist:p");
  expect(ids(arrange(items, ["playlist:p", "artist:b", "album:x", "artist:a"], rank))).toBe("playlist:p artist:b album:x artist:a");
});

it("something new stands above the first of its kind, what is gone leaves no hole", () => {
  const order = ["album:x", "artist:gone", "artist:b", "artist:a"];
  expect(ids(arrange(["artist:n2", "artist:n1", "artist:a", "artist:b", "album:x", "playlist:p"].map(row), order, rank))).toBe(
    "album:x artist:n2 artist:n1 artist:b artist:a playlist:p",
  );
});

it("the buttons in another order group it again", () => {
  expect(ids(regroup(["album:x", "artist:b", "playlist:p", "artist:a"].map(row), rank))).toBe("artist:b artist:a album:x playlist:p");
});
