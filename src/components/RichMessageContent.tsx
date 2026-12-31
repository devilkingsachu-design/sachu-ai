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

export interface ExamPageBlock {
  page: number;
  total: number;
  title: string;
  content: string;
}

export function parseExamPages(text: string): {
  pages: ExamPageBlock[];
  preamble: string;
  epilogue: string;
} {
  const openTagRegex = /<EXAM_PAGE\b([^>]*)>([\s\S]*?)<\/EXAM_PAGE>/gi;
  const matches = Array.from(text.matchAll(openTagRegex));

  if (matches.length === 0) {
    // Handle edge case where model started <EXAM_PAGE ...> without closing tag
    const unclosedMatch = text.match(/<EXAM_PAGE\b([^>]*)>([\s\S]+)$/i);
    if (!unclosedMatch || unclosedMatch.index === undefined) {
      return { pages: [], preamble: text, epilogue: '' };
    }
    const attrs = unclosedMatch[1] ?? '';
    const pageNum = Number(attrs.match(/page\s*=\s*["']?(\d+)["']?/i)?.[1] ?? '1') || 1;
    const title =
      attrs.match(/title\s*=\s*["']([^"']*)["']/i)?.[1]?.trim() || `Exam Page ${pageNum}`;
    const preamble = text.slice(0, unclosedMatch.index).trim();
    const content = (unclosedMatch[2] ?? '').trim();
    return {
      pages: content ? [{ page: pageNum, total: pageNum, title, content }] : [],
      preamble,
      epilogue: '',
    };
  }

  const rawPages: Array<{ page: number; title: string; content: string }> = [];
  const firstIdx = matches[0].index ?? 0;
  const lastMatch = matches[matches.length - 1];
  const lastEnd = (lastMatch.index ?? 0) + lastMatch[0].length;

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const attrs = m[1] ?? '';
    const pageNum = Number(attrs.match(/page\s*=\s*["']?(\d+)["']?/i)?.[1] ?? String(i + 1)) || i + 1;
    const title =
      attrs.match(/title\s*=\s*["']([^"']*)["']/i)?.[1]?.trim() || `Section ${pageNum}`;
    const content = (m[2] ?? '').trim();
    if (content) {
      rawPages.push({ page: pageNum, title, content });
    }
  }

  const total = rawPages.length;
  const pages: ExamPageBlock[] = rawPages.map((p, idx) => ({
    page: idx + 1,
    total,
    title: p.title,
    content: p.content,
  }));

  const preamble = text.slice(0, firstIdx).trim();
  const epilogue = text
    .slice(lastEnd)
    .replace(/<\/?EXAM_PAGE\b[^>]*>/gi, '')
    .trim();

  return { pages, preamble, epilogue };
}

/**
 * Cleans an AI message by stripping <EXAM_PAGE> wrapper tags, Mermaid diagram blocks,
 * and formatting syntax so strict-context quiz generation receives pure subject text.
 */
export function stripExamAndMermaidForQuiz(text: string): string {
  return text
    .replace(/```mermaid[\s\S]*?```/gi, '\n')
    .replace(/<EXAM_PAGE\b([^>]*)>/gi, (_m, attrs: string) => {
      const title = attrs.match(/title\s*=\s*["']([^"']*)["']/i)?.[1]?.trim();
      return title ? `\n${title}\n` : '\n';
    })
    .replace(/<\/EXAM_PAGE>/gi, '\n')
    .replace(/```[\w-]*\n?/g, '\n')
    .replace(/```/g, '')
    .replace(/^\s*\|[\s:|-]+\|\s*$/gm, '')
    .replace(/\|/g, ' · ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractSubjectTitleFromMessage(
  assistantText: string,
  precedingUserPrompt?: string
): string {
  const promptTrimmed = (precedingUserPrompt ?? '').trim();
  const isGenericPrompt =
    !promptTrimmed ||
    /^(?:quiz\s+me|test\s+me|start\s+quiz|ask\s+me\s+questions?|tell\s+me\s+more|continue|go\s+on)\b/i.test(
      promptTrimmed
    );

  if (!isGenericPrompt) {
    const cleanedFromPrompt = promptTrimmed
      .replace(/^(?:hey\s+)?sachu[,:\s]+/i, '')
      .replace(/^(?:please|can\s+you|could\s+you|would\s+you)\s+/i, '')
      .replace(
        /^(?:write|give(?:\s+me)?|prepare|generate|explain|describe|discuss|make|teach\s+me)\s+(?:an?\s+|the\s+)?/i,
        ''
      )
      .replace(
        /\b(?:full\s+essay|essay|long\s+answer|long\s+note|long\s+question|short\s+answer|short\s+note|short\s+question|question|notes?|summary|answer)\b/gi,
        ' '
      )
      .replace(/\b(?:for\s+mbbs|for\s+university(?:\s+exam)?|for\s+exam|mbbs|university\s+exam|with\s+diagrams?|and\s+diagrams?|in\s+detail|please|thank\s*you)\b/gi, ' ')
      .replace(/^(?:on|about|of|regarding|for|the)\s+/i, '')
      .replace(/[?.!,]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanedFromPrompt.length >= 3) {
      return cleanedFromPrompt.slice(0, 80);
    }
  }

  const withoutMermaidAndTags = assistantText
    .replace(/```mermaid[\s\S]*?```/gi, '')
    .replace(/<\/?EXAM_PAGE\b[^>]*>/gi, '\n')
    .trim();

  const headingMatch = withoutMermaidAndTags.match(/^#{1,3}\s+([^\n]+)/m);
  if (headingMatch?.[1]) {
    const cleanedHeading = headingMatch[1]
      .replace(/\*\*|__|\*|`/g, '')
      .replace(/^(?:definition|introduction|overview|summary)\s*[:\-–]\s*/i, '')
      .trim();
    if (cleanedHeading.length >= 3) {
      return cleanedHeading.slice(0, 80);
    }
  }

  const plainLines = stripExamAndMermaidForQuiz(assistantText)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 8 && !/^page\s+\d+/i.test(l));

  return (plainLines[0] ?? 'Selected Topic').slice(0, 80);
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
  if (/<EXAM_PAGE\b/i.test(text)) return true;
  if (/```mermaid/i.test(text)) return true;
  if (/^#{1,3}\s+/m.test(text)) return true;
  if (text.trim().length >= 160) return true;
  const bulletLines = text.match(/^(?:[-*•]|\d+\.)\s+/gm);
  return Boolean(bulletLines && bulletLines.length >= 2);
}

function renderMarkdownContent(
  markdownText: string,
  messageId: string,
  onZoomSvg?: (svgMarkup: string, title?: string) => void
) {
  return (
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
      {markdownText}
    </ReactMarkdown>
  );
}

export function RichMessageContent({
  messageId,
  text,
  isAssistant,
  referenceImages,
  onZoomImage,
  onZoomSvg,
}: RichMessageContentProps) {
  const [failedImageUrls, setFailedImageUrls] = useState<Record<string, boolean>>({});

  if (!isAssistant) {
    return (
      <p className="text-[13.5px] leading-relaxed text-slate-100 sm:text-sm whitespace-pre-wrap">
        {text}
      </p>
    );
  }

  const visibleImages = (referenceImages ?? []).filter((img) => {
    const key = img.thumbnailUrl || img.fullUrl;
    return key && !failedImageUrls[key];
  });

  const renderDiagramsStrip = (isExam: boolean) => {
    if (visibleImages.length === 0) return null;
    return (
      <div
        className={
          isExam
            ? 'rounded-2xl border border-cyan-300/25 bg-[#070E17]/90 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.4)]'
            : 'mt-3 space-y-1.5'
        }
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-[0.18em] text-cyan-300/95 uppercase">
            {isExam ? 'Anatomical Diagrams' : 'Reference Images'}
          </span>
          {isExam && (
            <span className="text-[10px] text-slate-400">Tap diagram to zoom</span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {visibleImages.map((img, idx) => {
            const imgKey = img.thumbnailUrl || img.fullUrl;
            return (
              <button
                key={`${imgKey}-${idx}`}
                type="button"
                onClick={() => onZoomImage?.(img)}
                className="group relative cursor-pointer overflow-hidden rounded-xl border border-white/15 bg-black/60 text-left transition-all hover:border-cyan-300/65"
              >
                <img
                  src={img.thumbnailUrl}
                  alt={img.title}
                  loading="lazy"
                  onError={() =>
                    setFailedImageUrls((prev) => ({
                      ...prev,
                      [imgKey]: true,
                    }))
                  }
                  className="h-32 w-full bg-[#0A131E] object-contain p-1 transition-transform duration-200 group-hover:scale-105"
                />
                <div className="line-clamp-2 border-t border-white/10 px-2 py-1.5 text-[10px] leading-tight text-slate-200">
                  {img.title}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const { pages, preamble, epilogue } = parseExamPages(text);

  if (pages.length > 0) {
    const insertDiagramAfterPage = pages.length >= 2 ? 2 : 1;
    let diagramRendered = false;

    return (
      <div className="sachu-markdown space-y-3 text-[13.5px] leading-relaxed text-slate-100 sm:text-sm">
        {preamble && (
          <div className="space-y-2">{renderMarkdownContent(preamble, messageId, onZoomSvg)}</div>
        )}

        {pages.map((p) => {
          const shouldAttachDiagramAfter =
            visibleImages.length > 0 && !diagramRendered && p.page === insertDiagramAfterPage;
          if (shouldAttachDiagramAfter) diagramRendered = true;

          return (
            <div key={`${messageId}-page-${p.page}`} className="space-y-3">
              <section className="rounded-2xl border border-cyan-300/25 bg-[#070E17]/92 p-4 shadow-[0_10px_28px_rgba(0,0,0,0.48)]">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-cyan-300/20 pb-2.5">
                  <span
                    className="inline-flex items-center rounded-md border border-cyan-300/45 bg-cyan-400/15 px-2.5 py-0.5 text-[10px] font-bold tracking-[0.16em] text-cyan-200 uppercase"
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    PAGE {p.page} OF {p.total}
                  </span>
                  <h3 className="text-xs font-semibold tracking-[0.04em] text-cyan-100 sm:text-[13px]">
                    {p.title}
                  </h3>
                </div>
                <div className="space-y-2">
                  {renderMarkdownContent(p.content, messageId, onZoomSvg)}
                </div>
              </section>
              {shouldAttachDiagramAfter && renderDiagramsStrip(true)}
            </div>
          );
        })}

        {!diagramRendered && renderDiagramsStrip(true)}

        {epilogue && (
          <div className="space-y-2">{renderMarkdownContent(epilogue, messageId, onZoomSvg)}</div>
        )}
      </div>
    );
  }

  return (
    <div className="sachu-markdown space-y-2 text-[13.5px] leading-relaxed text-slate-100 sm:text-sm">
      {renderMarkdownContent(text, messageId, onZoomSvg)}
      {renderDiagramsStrip(false)}
    </div>
  );
}
