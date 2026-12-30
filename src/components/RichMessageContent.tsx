import { useEffect, useId, useState } from 'react';
import mermaid from 'mermaid';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Maximize2 } from 'lucide-react';
import type { ReferenceImage } from '../types/assistant';

let mermaidInitialized = false;

function ensureMermaidInitialized() {
  if (mermaidInitialized) return;
  mermaidInitialized = true;
  try {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'dark',
      securityLevel: 'strict',
      fontFamily: 'Inter, system-ui, sans-serif',
      themeVariables: {
        darkMode: true,
        background: '#071019',
        primaryColor: '#0E2433',
        primaryTextColor: '#E0F2FE',
        primaryBorderColor: '#22D3EE',
        secondaryColor: '#101C2A',
        secondaryTextColor: '#CBD5E1',
        secondaryBorderColor: '#38BDF8',
        tertiaryColor: '#0B1220',
        lineColor: '#67E8F9',
        textColor: '#E2E8F0',
        nodeBkg: '#0E2433',
        nodeBorder: '#22D3EE',
        mainBkg: '#0E2433',
        edgeLabelBackground: '#071019',
      },
      flowchart: {
        curve: 'basis',
      },
    });
  } catch {
    // ignore repeat init errors
  }
}

interface MermaidDiagramProps {
  code: string;
  messageId: string;
  onZoomSvg?: (svgMarkup: string, title?: string) => void;
}

function MermaidDiagramBlock({ code, messageId, onZoomSvg }: MermaidDiagramProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [svg, setSvg] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const trimmed = code.trim();
    if (!trimmed) return;
    ensureMermaidInitialized();
    const renderId = `sachu_mermaid_${reactId}_${Date.now()}`;
    mermaid
      .render(renderId, trimmed)
      .then((res) => {
        if (!active) return;
        setSvg(res.svg);
        setFailed(false);
      })
      .catch(() => {
        if (!active) return;
        setSvg('');
        setFailed(true);
        // Clean up any detached error container Mermaid may append to body
        const stray = document.getElementById(`d${renderId}`);
        if (stray) stray.remove();
      });
    return () => {
      active = false;
    };
  }, [code, reactId]);

  if (failed) {
    return (
      <pre className="my-2.5 overflow-x-auto rounded-xl border border-white/10 bg-black/55 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
        <code>{code}</code>
      </pre>
    );
  }

  if (!svg) {
    return (
      <div className="my-2.5 rounded-xl border border-cyan-300/20 bg-[#071019]/90 px-3 py-4 text-center text-[11px] tracking-[0.12em] text-cyan-200/80 uppercase">
        Rendering flowchart…
      </div>
    );
  }

  return (
    <div
      data-mermaid-container={messageId}
      className="group relative my-3 overflow-x-auto rounded-xl border border-cyan-300/30 bg-[#071019]/95 p-3 shadow-[inset_0_0_24px_rgba(34,211,238,0.06)]"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold tracking-[0.18em] text-cyan-300/90 uppercase">
          Flowchart / Diagram
        </span>
        {onZoomSvg && (
          <button
            type="button"
            onClick={() => onZoomSvg(svg, 'Flowchart / Diagram')}
            aria-label="Zoom flowchart"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-300/30 bg-cyan-400/10 px-2 py-0.5 text-[10px] font-medium text-cyan-100 transition-colors hover:bg-cyan-400/20"
          >
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
            Zoom
          </button>
        )}
      </div>
      <div
        className="flex min-w-0 justify-center [&_svg]:h-auto [&_svg]:max-w-full"
        onClick={() => onZoomSvg?.(svg, 'Flowchart / Diagram')}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}

interface RichMessageContentProps {
  messageId: string;
  text: string;
  isAssistant: boolean;
  referenceImages?: ReferenceImage[];
  onZoomImage?: (image: ReferenceImage) => void;
  onZoomSvg?: (svgMarkup: string, title?: string) => void;
}

export function isDetailedAnswer(text: string, referenceImages?: ReferenceImage[]): boolean {
  if (referenceImages && referenceImages.length > 0) return true;
  if (/```mermaid/i.test(text)) return true;
  if (/^#{1,3}\s+/m.test(text)) return true;
  if (text.trim().length >= 160) return true;
  const bulletLines = text.match(/^(?:[-*•]|\d+\.)\s+/gm);
  return Boolean(bulletLines && bulletLines.length >= 2);
}

export function RichMessageContent({
  messageId,
  text,
  isAssistant,
  referenceImages,
  onZoomImage,
  onZoomSvg,
}: RichMessageContentProps) {
  if (!isAssistant) {
    return (
      <p className="text-[13.5px] leading-relaxed text-slate-100 sm:text-sm whitespace-pre-wrap">
        {text}
      </p>
    );
  }

  return (
    <div className="sachu-markdown space-y-2 text-[13.5px] leading-relaxed text-slate-100 sm:text-sm">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h3 className="mt-2 border-b border-cyan-300/20 pb-1 text-[15px] font-bold tracking-[0.02em] text-cyan-100">
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h4 className="mt-2.5 text-[14px] font-bold tracking-[0.02em] text-cyan-200">
              {children}
            </h4>
          ),
          h3: ({ children }) => (
            <h5 className="mt-2 text-[13px] font-semibold tracking-[0.03em] text-sky-200">
              {children}
            </h5>
          ),
          p: ({ children }) => <p className="leading-relaxed text-slate-100">{children}</p>,
          strong: ({ children }) => (
            <strong className="font-semibold text-white">{children}</strong>
          ),
          ul: ({ children }) => (
            <ul className="my-1.5 list-disc space-y-1 pl-5 text-slate-100 marker:text-cyan-300">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-1.5 list-decimal space-y-1 pl-5 text-slate-100 marker:text-cyan-300">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-2 border-l-2 border-cyan-300/55 bg-cyan-400/5 py-1.5 pl-3 text-slate-200 italic">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <div className="my-2.5 overflow-x-auto rounded-xl border border-white/12 bg-black/45">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-cyan-300/25 bg-cyan-400/10 text-cyan-100">
              {children}
            </thead>
          ),
          th: ({ children }) => <th className="px-3 py-2 font-semibold">{children}</th>,
          td: ({ children }) => (
            <td className="border-t border-white/8 px-3 py-1.5 text-slate-200">{children}</td>
          ),
          hr: () => <hr className="my-2 border-white/10" />,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                if (href && window.AndroidBridge?.openExternalUrl) {
                  e.preventDefault();
                  window.AndroidBridge.openExternalUrl(href);
                }
              }}
              className="text-cyan-300 underline decoration-cyan-300/40 underline-offset-2 hover:text-cyan-200"
            >
              {children}
            </a>
          ),
          code: ({ className, children }) => {
            const match = /language-([\w-]+)/.exec(className || '');
            const lang = match?.[1]?.toLowerCase() ?? '';
            const rawCode = String(children ?? '').replace(/\n$/, '');

            if (lang === 'mermaid') {
              return (
                <MermaidDiagramBlock
                  code={rawCode}
                  messageId={messageId}
                  onZoomSvg={onZoomSvg}
                />
              );
            }

            const isBlock = Boolean(match) || rawCode.includes('\n');
            if (isBlock) {
              return (
                <pre className="my-2 overflow-x-auto rounded-xl border border-white/12 bg-black/60 p-3 font-mono text-[11.5px] leading-relaxed text-cyan-100">
                  <code>{rawCode}</code>
                </pre>
              );
            }

            return (
              <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[12px] text-cyan-200">
                {rawCode}
              </code>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>

      {referenceImages && referenceImages.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <div className="text-[10px] font-semibold tracking-[0.18em] text-cyan-300/90 uppercase">
            Reference Images
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {referenceImages.map((img, idx) => (
              <button
                key={`${img.fullUrl}-${idx}`}
                type="button"
                onClick={() => onZoomImage?.(img)}
                className="group relative cursor-pointer overflow-hidden rounded-xl border border-white/15 bg-black/55 text-left transition-all hover:border-cyan-300/60"
              >
                <img
                  src={img.thumbnailUrl}
                  alt={img.title}
                  loading="lazy"
                  className="h-28 w-full object-cover transition-transform duration-200 group-hover:scale-105"
                />
                <div className="line-clamp-2 px-2 py-1.5 text-[10px] leading-tight text-slate-200">
                  {img.title}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
