// What changed in SpriteCollab between two copies of its tracker.json. Pure: no files, no network.

// { "0838": { name, sprite, portrait }, "0838/0000/0001": ... }: the dates each was last changed, "" for none.
export function flatten(tracker) {
  const out = {};
  const walk = (node, path, species, forms) => {
    out[path] = { name: species + (forms.length ? ` (${forms.join(", ")})` : ""), sprite: node.sprite_modified ?? "", portrait: node.portrait_modified ?? "" };
    for (const [id, sub] of Object.entries(node.subgroups ?? {})) {
      walk(sub, `${path}/${id}`, species, sub.name ? [...forms, sub.name.replace(/_/g, " ")] : forms);
    }
  };
  for (const [dex, node] of Object.entries(tracker)) if (Number(dex) > 0) walk(node, dex, node.name.replace(/_/g, " "), []);
  return out;
}

// [{ dex, path, name, kind: "sprite" | "portrait", isNew }], in Pokédex order.
export function changes(before, after) {
  const out = [];
  for (const path of Object.keys(after).sort()) {
    for (const kind of ["sprite", "portrait"]) {
      const was = before[path]?.[kind] ?? "";
      const now = after[path][kind];
      if (now && now !== was) out.push({ dex: Number(path.slice(0, 4)), path, name: after[path].name, kind, isNew: !was });
    }
  }
  return out;
}
