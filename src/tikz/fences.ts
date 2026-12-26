import type { Text } from "@codemirror/state";
import { findRenderableCodeFences } from "../markdownProtection";

export interface TikzFenceBlock {
  from: number;
  to: number;
  widgetAt: number;
  source: string;
}

export function findTikzFenceBlocks(
  doc: Text,
  language: string,
): TikzFenceBlock[] {
  return findRenderableCodeFences(doc.toString(), language).map(({ from, to, source }) => {
    const end = doc.lineAt(to - 1).to;
    return { from, to: end, widgetAt: end, source };
  });
}

export function findTikzFenceBlockAt(
  blocks: readonly TikzFenceBlock[],
  position: number,
): TikzFenceBlock | undefined {
  return blocks.find(
    (block) => position >= block.from && position < block.to,
  );
}
