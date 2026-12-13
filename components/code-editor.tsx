'use client';

import React, { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { resolveCodeLanguage } from '@/lib/code-language';

export interface CodeEditorHandle {
  openSearch: () => void;
}

interface CodeEditorProps {
  filename: string;
  value: string;
  onChange: (nextValue: string) => void;
  onSave?: () => void;
  onStatsChange?: (stats: { lines: number; chars: number }) => void;
  editorActionRef?: React.MutableRefObject<CodeEditorHandle | null>;
  wordWrap?: boolean;
  readOnly?: boolean;
}

const cmntyEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#0b1024',
      color: '#f2f5ff',
      fontSize: '12px',
      fontFamily: 'var(--font-mono), ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      minHeight: '420px',
    },
    '.cm-scroller': {
      overflow: 'auto',
      minHeight: '420px',
      maxHeight: '65vh',
      fontFamily: 'inherit',
      lineHeight: '1.6',
    },
    '.cm-content': {
      padding: '12px 0',
      caretColor: '#f2f5ff',
    },
    '.cm-line': {
      padding: '0 14px 0 8px',
    },
    '.cm-gutters': {
      backgroundColor: '#101630',
      color: '#7f8ab8',
      borderRight: '2px solid #070a1a',
      minWidth: '42px',
      userSelect: 'none',
    },
    '.cm-activeLineGutter': {
      backgroundColor: '#1b2247',
      color: '#f2f5ff',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.04)',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(108, 200, 255, 0.25) !important',
    },
    '&.cm-focused': {
      outline: 'none',
    },
    '.cm-panels': {
      backgroundColor: '#151c3b',
      color: '#f2f5ff',
      borderTop: '2px solid #070a1a',
      borderBottom: '2px solid #070a1a',
    },
    '.cm-textfield': {
      backgroundColor: '#0b1024',
      color: '#f2f5ff',
      border: '2px solid #070a1a',
      borderRadius: '8px',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: '#242c58',
      color: '#f2f5ff',
      border: '2px solid #070a1a',
      borderRadius: '8px',
    },
  },
  { dark: true }
);

export default function CodeEditor({
  filename,
  value,
  onChange,
  onSave,
  onStatsChange,
  editorActionRef,
  wordWrap = false,
  readOnly = false,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const labelCompartmentRef = useRef(new Compartment());
  const wrapCompartmentRef = useRef(new Compartment());

  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onStatsRef = useRef(onStatsChange);
  const latestValueRef = useRef(value);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    onStatsRef.current = onStatsChange;
  }, [onStatsChange]);

  useEffect(() => {
    latestValueRef.current = value;
  }, [value]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const langComp = languageCompartmentRef.current;
    const readOnlyComp = readOnlyCompartmentRef.current;
    const labelComp = labelCompartmentRef.current;
    const wrapComp = wrapCompartmentRef.current;

    const state = EditorState.create({
      doc: latestValueRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        oneDark,
        cmntyEditorTheme,
        langComp.of([]),
        readOnlyComp.of([]),
        labelComp.of([]),
        wrapComp.of([]),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextDoc = update.state.doc.toString();
            latestValueRef.current = nextDoc;
            onChangeRef.current(nextDoc);
            onStatsRef.current?.({
              lines: update.state.doc.lines,
              chars: update.state.doc.length,
            });
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;

    onStatsRef.current?.({
      lines: state.doc.lines,
      chars: state.doc.length,
    });

    if (editorActionRef) {
      editorActionRef.current = {
        openSearch: () => {
          const activeView = viewRef.current;
          if (!activeView) return;
          activeView.focus();
          openSearchPanel(activeView);
        },
      };
    }

    return () => {
      if (editorActionRef) {
        editorActionRef.current = null;
      }
      viewRef.current = null;
      view.destroy();
    };
  }, [editorActionRef]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    view.dispatch({
      effects: labelCompartmentRef.current.reconfigure(
        EditorView.contentAttributes.of({
          'aria-label': `Editor kode untuk ${filename}`,
          spellcheck: 'false',
        })
      ),
    });

    const resolved = resolveCodeLanguage(filename);
    if (resolved.support) {
      view.dispatch({
        effects: languageCompartmentRef.current.reconfigure(resolved.support),
      });
      return;
    }

    if (!resolved.fallbackDescription) {
      view.dispatch({
        effects: languageCompartmentRef.current.reconfigure([]),
      });
      return;
    }

    let cancelled = false;
    try {
      void resolved.fallbackDescription
        .load()
        .then((support) => {
          if (cancelled || !viewRef.current) return;
          viewRef.current.dispatch({
            effects: languageCompartmentRef.current.reconfigure(support),
          });
        })
        .catch(() => {
          if (cancelled || !viewRef.current) return;
          viewRef.current.dispatch({
            effects: languageCompartmentRef.current.reconfigure([]),
          });
        });
    } catch {
      view.dispatch({
        effects: languageCompartmentRef.current.reconfigure([]),
      });
    }

    return () => {
      cancelled = true;
    };
  }, [filename]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (value !== currentDoc) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
      });
      latestValueRef.current = value;
      onStatsRef.current?.({
        lines: view.state.doc.lines,
        chars: view.state.doc.length,
      });
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      data-testid="code-editor"
      data-language={resolveCodeLanguage(filename).name}
      className="w-full min-w-0 overflow-hidden min-h-[420px] bg-[#0b1024] text-slate-100"
    />
  );
}
