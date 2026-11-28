import { useEffect, useId, useState } from 'react';

type Mermaid = typeof import('mermaid').default;
let mermaidPromise: Promise<Mermaid> | null = null;

// Mermaid is large, so it loads the first time a diagram is shown.
function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import('mermaid').then(({ default: m }) => {
    m.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: 'Onest, system-ui, sans-serif',
      themeVariables: {
        darkMode: true,
        background: '#1d222a',
        primaryColor: '#2b323e',
        primaryTextColor: '#c9d0da',
        primaryBorderColor: '#435064',
        secondaryColor: '#242a34',
        tertiaryColor: '#242a34',
        lineColor: '#6a7789',
        textColor: '#c9d0da',
        mainBkg: '#2b323e',
        nodeBorder: '#435064',
        clusterBkg: '#242a34',
        clusterBorder: '#2e3644',
        edgeLabelBackground: '#1d222a',
        noteBkgColor: 'rgba(212,160,23,0.12)',
        noteBorderColor: '#d4a017',
        noteTextColor: '#c9d0da',
      },
    });
    return m;
  });
  return mermaidPromise;
}

export function MermaidArtifact({ source }: { source: string }) {
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    loadMermaid()
      .then((m) => m.render(id, source))
      .then(({ svg }) => alive && setSvg(svg))
      .catch((err: unknown) => {
        if (!alive) return;
        setSvg(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => document.getElementById(`d${id}`)?.remove()); // mermaid's scratch node on failure
    return () => {
      alive = false;
    };
  }, [id, source]);

  if (error) {
    return (
      <div data-canvas-scroll className="h-full overflow-auto p-4 font-mono text-[12px] text-danger select-text">
        {error}
      </div>
    );
  }
  return (
    <div
      data-canvas-scroll
      className="mermaid-body flex h-full items-center justify-center overflow-auto p-4"
      // Rendered by mermaid with securityLevel 'strict' (DOMPurify-sanitised SVG).
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
}
