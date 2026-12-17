import { createContext, memo, useContext } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { LinkIcon, linkSource } from "./link-source";

/** True inside a markdown link, so an image in a link does not become a link in a link. */
const InLink = createContext(false);

/**
 * A markdown image (`![alt](url)`) is never loaded: bot text can contain any URL, and an
 * `<img>` would make the browser contact that host by itself. It becomes a plain link with
 * the alt text instead, which only leaves the app if the person clicks it.
 */
function ImageAsLink({ src, alt }: { src?: string | Blob; alt?: string }) {
  const inLink = useContext(InLink);
  const label = alt?.trim() ? `Bild: ${alt.trim()}` : "Bild";
  const href = typeof src === "string" ? src : undefined;
  if (inLink || !href) return <span data-testid="md-image">{label}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" data-testid="md-image">
      {label}
    </a>
  );
}

/** Bot text as markdown. Raw HTML is not rendered (react-markdown's default), nor are images. */
export const Markdown = memo(function Markdown({ text, compactUrls }: { text: string; compactUrls?: boolean }) {
  return (
    <div className="prose-msg">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children, node }) => {
            const source = linkSource(href, children, !!compactUrls, { text, offset: node?.position?.start.offset });
            return (
              <a href={href} target="_blank" rel="noreferrer noopener" title={source ? href : undefined}
                className={source ? "source-link" : undefined}>
                {source && <LinkIcon {...source} />}
                <InLink.Provider value={true}>{source?.label ?? children}</InLink.Provider>
              </a>
            );
          },
          img: ({ src, alt }) => <ImageAsLink src={src} alt={alt} />,
          // A wide table scrolls sideways inside the message bubble instead of spilling out of it.
          table: ({ children }) => (
            <div className="scroll-thin max-w-full overflow-x-auto" data-testid="md-table">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
