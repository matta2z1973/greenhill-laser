import { compose, IDENTITY, rotate, scale, skewX, skewY, translate, type Mat } from "../geometry";
import { parseNumberList } from "./numbers";

/** Parse an SVG `transform` attribute (a list applied left-to-right as written). */
export function parseTransform(attr: string | null | undefined): Mat {
  if (!attr) return IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  const mats: Mat[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(attr))) {
    const n = parseNumberList(m[2]);
    switch (m[1]) {
      case "matrix":
        if (n.length >= 6) mats.push([n[0], n[1], n[2], n[3], n[4], n[5]]);
        break;
      case "translate":
        mats.push(translate(n[0] ?? 0, n[1] ?? 0));
        break;
      case "scale":
        mats.push(scale(n[0] ?? 1, n[1] ?? n[0] ?? 1));
        break;
      case "rotate":
        mats.push(rotate(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0));
        break;
      case "skewX":
        mats.push(skewX(n[0] ?? 0));
        break;
      case "skewY":
        mats.push(skewY(n[0] ?? 0));
        break;
    }
  }
  return mats.length ? compose(...mats) : IDENTITY;
}
