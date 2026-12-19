export type AriaNode = {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  children?: AriaNode[];
  [key: string]: unknown;
};

export function findAriaNode(tree: unknown, ref: string): AriaNode | undefined {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const match = findAriaNode(child, ref);

      if (match) return match;
    }

    return;
  }

  if (!tree || typeof tree !== 'object') return;
  const node = tree as AriaNode;

  return node.ref === ref ? node : findAriaNode(node.children, ref);
}
