import path from "node:path";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { resolveConfig } from "vite";
import { Editor, EditorContent } from "@tiptap/react";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { CustomCodeBlock } from "@docmost/editor-ext/src/lib/custom-code-block/custom-code-block.ts";
import { lowlight } from "@/features/editor/extensions/code-block-lowlight.ts";
import CodeBlockView from "@/features/editor/components/code-block/code-block-view.tsx";
import ReadonlyCodeBlockView from "@/features/editor/components/code-block/readonly-code-block-view.tsx";
import type { NodeViewProps } from "@tiptap/react";

const clipboardMock = vi.hoisted(() => ({
  copy: vi.fn(),
}));

const mermaidMocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({
    svg: '<svg data-testid="mermaid-preview"></svg>',
  })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-clipboard", () => ({
  useClipboard: () => ({
    copy: clipboardMock.copy,
    copied: false,
    reset: vi.fn(),
    error: null,
  }),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: mermaidMocks.initialize,
    render: mermaidMocks.render,
  },
}));

const activeEditors: Editor[] = [];

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  (window as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

afterEach(() => {
  cleanup();
  for (const editor of activeEditors.splice(0)) {
    editor.destroy();
  }
  clipboardMock.copy.mockReset();
  mermaidMocks.initialize.mockClear();
  mermaidMocks.render.mockClear();
});

type CodeBlockContentView = ComponentType<NodeViewProps>;

function codeBlockDocument(code: string, language: string | null = null) {
  return {
    type: "doc",
    content: [
      {
        type: "codeBlock",
        attrs: { language },
        content: code.length ? [{ type: "text", text: code }] : [],
      },
    ],
  };
}

function mountCodeBlock(
  content: unknown,
  {
    view = CodeBlockView,
    editable = true,
  }: { view?: CodeBlockContentView; editable?: boolean } = {},
) {
  const editor = new Editor({
    editable,
    extensions: [
      Document,
      Paragraph,
      Text,
      CustomCodeBlock.configure({
        view,
        // @ts-ignore -- lowlight is custom extension option
        lowlight,
        enableTabIndentation: true,
        tabSize: 2,
        HTMLAttributes: { spellcheck: false },
      }),
    ],
    content: content as any,
  });
  activeEditors.push(editor);

  const result = render(
    <MantineProvider>
      <EditorContent editor={editor} />
    </MantineProvider>,
  );

  return { editor, ...result };
}

function getCodeBlockDom(container: HTMLElement) {
  const pre = container.querySelector(".codeBlock pre") as HTMLPreElement | null;
  expect(pre).not.toBeNull();
  const codeElement = pre!.querySelector(
    "[data-node-view-content-react]",
  ) as HTMLElement | null;
  return { pre: pre!, codeElement };
}

async function expectCodeVisible(
  container: HTMLElement,
  expected: string,
) {
  await waitFor(() => {
    const { pre, codeElement } = getCodeBlockDom(container);
    expect(pre.hidden).toBe(false);
    expect(codeElement).not.toBeNull();
    expect(codeElement!.tagName).toBe("CODE");
    expect(pre.contains(codeElement!)).toBe(true);
    expect(codeElement!.textContent).toBe(expected);
    expect(pre.textContent).toBe(expected);
  });
}

describe("@tiptap/react singleton in the client production bundle", () => {
  it("resolves both editor-ext CJS require and client ESM imports to the same ESM entry", async () => {
    const appRoot = path.resolve(__dirname, "../../../../..");
    const repoRoot = path.resolve(appRoot, "../..");
    const resolved = await resolveConfig(
      {
        root: appRoot,
        configFile: path.join(appRoot, "vite.config.ts"),
        logLevel: "silent",
      },
      "build",
    );
    const expected = path.resolve(
      repoRoot,
      "node_modules/@tiptap/react/dist/index.js",
    );

    const reactAliases = (resolved.resolve.alias as any[]).filter((entry) => {
      const find = entry.find;
      return find instanceof RegExp
        ? find.test("@tiptap/react")
        : find === "@tiptap/react";
    });

    expect(
      reactAliases.some((entry) => entry.replacement === expected),
    ).toBe(true);
  });
});

describe("existing multiline code block flows", () => {
  const multilineCode = [
    "function compute(items) {",
    "  const total = items.reduce((sum, item) => {",
    "    return sum + item.value;",
    "  }, 0);",
    "  return total;",
    "}",
  ].join("\n");

  it("shows existing multiline code in edit mode, after reload, and after mode switches", async () => {
    const initial = codeBlockDocument(multilineCode, "typescript");
    const edit = mountCodeBlock(initial);
    await expectCodeVisible(edit.container, multilineCode);

    // Reload: load the same persisted document into a fresh editor before
    // mounting EditorContent, matching an existing page open.
    const saved = edit.editor.getJSON();
    edit.unmount();
    edit.editor.destroy();
    activeEditors.splice(activeEditors.indexOf(edit.editor), 1);

    const reloaded = mountCodeBlock(saved);
    await expectCodeVisible(reloaded.container, multilineCode);

    // Switch edit -> readonly -> edit with the persisted document.
    const reloadedSaved = reloaded.editor.getJSON();
    reloaded.unmount();
    reloaded.editor.destroy();
    activeEditors.splice(activeEditors.indexOf(reloaded.editor), 1);

    const readonly = mountCodeBlock(reloadedSaved, {
      view: ReadonlyCodeBlockView,
      editable: false,
    });
    await expectCodeVisible(readonly.container, multilineCode);

    readonly.editor.setEditable(true);
    await expectCodeVisible(readonly.container, multilineCode);
    readonly.editor.setEditable(false);
    await expectCodeVisible(readonly.container, multilineCode);
  });

  it("keeps indentation and newlines while editing, then persists them on reload", async () => {
    const edit = mountCodeBlock(
      codeBlockDocument(multilineCode, "typescript"),
    );
    await expectCodeVisible(edit.container, multilineCode);

    let codePos = -1;
    edit.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "codeBlock") {
        codePos = pos;
        return false;
      }
      return true;
    });
    expect(codePos).toBeGreaterThanOrEqual(0);
    const codeNode = edit.editor.state.doc.nodeAt(codePos)!;
    const insertPos = codePos + codeNode.nodeSize - 1;
    const appended = "\n  const doubled = total * 2;";
    const editedCode = multilineCode + appended;

    act(() => {
      edit.editor.view.dispatch(
        edit.editor.state.tr.insertText(appended, insertPos),
      );
    });

    await expectCodeVisible(edit.container, editedCode);
    expect(edit.editor.state.doc.textContent).toBe(editedCode);
    expect(
      (edit.editor.getJSON() as any).content[0].content[0].text,
    ).toBe(editedCode);

    const editedJson = edit.editor.getJSON();
    edit.unmount();
    edit.editor.destroy();
    activeEditors.splice(activeEditors.indexOf(edit.editor), 1);

    const reloaded = mountCodeBlock(editedJson);
    await expectCodeVisible(reloaded.container, editedCode);
  });

  it("copies the exact multiline code as plain text and Markdown", async () => {
    const edit = mountCodeBlock(
      codeBlockDocument(multilineCode, "typescript"),
    );
    await expectCodeVisible(edit.container, multilineCode);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(await screen.findByText("Copy as plain text"));
    await waitFor(() => {
      expect(clipboardMock.copy).toHaveBeenCalledWith(multilineCode);
    });

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(await screen.findByText("Copy as Markdown"));
    await waitFor(() => {
      expect(clipboardMock.copy).toHaveBeenCalledWith(
        `\`\`\`typescript\n${multilineCode}\n\`\`\``,
      );
    });
  });
});

describe("code block preview regressions", () => {
  it("keeps the Mermaid preview rendered while hiding the source pre", async () => {
    const mermaidCode = [
      "graph TD",
      "  A[Start] --> B{Ready?}",
      "  B -->|Yes| C[Ship]",
    ].join("\n");
    const view = mountCodeBlock(codeBlockDocument(mermaidCode, "mermaid"));

    await waitFor(() => {
      const { pre } = getCodeBlockDom(view.container);
      expect(pre.textContent).toBe(mermaidCode);
      expect(pre.hidden).toBe(true);
      expect(
        view.container.querySelector('svg[data-testid="mermaid-preview"]'),
      ).not.toBeNull();
    });
    expect(mermaidMocks.render).toHaveBeenCalledWith(
      expect.stringContaining("mermaid-"),
      mermaidCode,
    );
  });

  it("renders the HTML iframe preview from multiline source while hiding the pre", async () => {
    const htmlCode = [
      "<section>",
      '  <h1 data-testid="heading">Hello</h1>',
      "</section>",
    ].join("\n");
    const view = mountCodeBlock(codeBlockDocument(htmlCode, "html"));

    await waitFor(() => {
      const { pre } = getCodeBlockDom(view.container);
      const iframe = view.container.querySelector(
        'iframe[title="HTML preview"]',
      ) as HTMLIFrameElement | null;
      expect(pre.textContent).toBe(htmlCode);
      expect(pre.hidden).toBe(true);
      expect(iframe).not.toBeNull();
      expect(iframe!.getAttribute("srcdoc")).toBe(htmlCode);
    });
  });
});
