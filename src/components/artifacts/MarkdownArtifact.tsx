import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Markdown rendered natively (no iframe). Raw HTML in the source is not
 * rendered (no rehype-raw), so this can't run script. Links open in the
 * system browser via the main process's window-open handler.
 */
export function MarkdownArtifact({ source }: { source: string }) {
  return (
    <div data-canvas-scroll className="md-body h-full overflow-auto px-5 py-4 select-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                if (href && /^https?:\/\//.test(href)) window.open(href);
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
