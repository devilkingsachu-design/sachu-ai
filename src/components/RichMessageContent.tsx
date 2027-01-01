import { useEffect, useId, useMemo, useRef, useState } from 'react';
import mermaid from 'mermaid';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Maximize2, Pause, Play, RotateCcw } from 'lucide-react';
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

export interface InteractiveAnimationBlock {
  id: string;
  title: string;
  html: string;
}

const ANIMATION_CONTROL_SHIM = `<script>
(function(){
  var _paused = false;
  var _queued = [];
  var _origRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = function(cb){
    if (_paused) {
      _queued.push(cb);
      return _queued.length;
    }
    return _origRAF(cb);
  };
  window.addEventListener('message', function(e){
    if (e && e.data === 'REPLAY') {
      location.reload();
      return;
    }
    var d = e && e.data;
    if (!d || d.type !== 'sachu_anim_toggle') return;
    var nextPaused = Boolean(d.paused);
    if (_paused && !nextPaused) {
      _paused = false;
      var batch = _queued.splice(0, _queued.length);
      for (var i = 0; i < batch.length; i++) {
        try { _origRAF(batch[i]); } catch (err) {}
      }
    } else {
      _paused = nextPaused;
    }
  });
})();
</script>`;

function stripMarkdownFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:html|htm|xml|svg)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function injectAnimationControlShim(rawHtml: string): string {
  const cleaned = stripMarkdownFences(rawHtml);

  const hasDoc = /<!doctype\s+html|<html[\s>]/i.test(cleaned);
  const fullDoc = hasDoc
    ? cleaned
    : `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#020617;}</style></head><body>${cleaned}</body></html>`;

  if (/<head[^>]*>/i.test(fullDoc)) {
    return fullDoc.replace(/<head[^>]*>/i, (m) => `${m}${ANIMATION_CONTROL_SHIM}`);
  }
  if (/<script[^>]*>/i.test(fullDoc)) {
    return fullDoc.replace(/<script[^>]*>/i, (m) => `${ANIMATION_CONTROL_SHIM}${m}`);
  }
  return `${ANIMATION_CONTROL_SHIM}${fullDoc}`;
}

export function extractInteractiveAnimations(text: string): {
  cleanText: string;
  animations: InteractiveAnimationBlock[];
} {
  const animations: InteractiveAnimationBlock[] = [];
  const closedRegex = /<SACHU_ANIMATION\b([^>]*)>([\s\S]*?)<\/SACHU_ANIMATION>/gi;

  let cleanText = text.replace(closedRegex, (_match, attrs: string, body: string) => {
    const title =
      attrs.match(/title\s*=\s*["']([^"']*)["']/i)?.[1]?.trim() ||
      `Interactive Simulation ${animations.length + 1}`;
    const html = stripMarkdownFences(body ?? '');
    if (html) {
      animations.push({
        id: `anim-${animations.length + 1}`,
        title,
        html,
      });
    }
    return '';
  });

  // Guard against unclosed <SACHU_ANIMATION> tags so raw HTML/JS never pollutes markdown
  const unclosedMatch = cleanText.match(/<SACHU_ANIMATION\b([^>]*)>([\s\S]+)$/i);
  if (unclosedMatch && unclosedMatch.index !== undefined) {
    const attrs = unclosedMatch[1] ?? '';
    const title =
      attrs.match(/title\s*=\s*["']([^"']*)["']/i)?.[1]?.trim() ||
      `Interactive Simulation ${animations.length + 1}`;
    const body = stripMarkdownFences(unclosedMatch[2] ?? '');
    if (body && /<canvas\b/i.test(body)) {
      const closedBody = /<\/script>/i.test(body)
        ? `${body}\n</body></html>`
        : `${body}\n</script></body></html>`;
      animations.push({
        id: `anim-${animations.length + 1}`,
        title,
        html: closedBody,
      });
    }
    cleanText = cleanText.slice(0, unclosedMatch.index);
  }

  return {
    cleanText: cleanText.trim(),
    animations,
  };
}

function InteractiveAnimationCard({ animation }: { animation: InteractiveAnimationBlock }) {
  const [paused, setPaused] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const animationHtml = useMemo(
    () => injectAnimationControlShim(animation.html),
    [animation.html]
  );

  const handleTogglePlayPause = () => {
    const nextPaused = !paused;
    setPaused(nextPaused);
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'sachu_anim_toggle', paused: nextPaused },
        '*'
      );
    } catch {
      // ignore sandbox postMessage errors
    }
  };

  const handleReplay = () => {
    setPaused(false);
    try {
      iframeRef.current?.contentWindow?.postMessage('REPLAY', '*');
    } catch {
      // ignore sandbox postMessage errors
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-cyan-400/35 bg-[#060D18]/95 p-3 shadow-[0_10px_28px_rgba(0,0,0,0.48)]">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center rounded-md border border-cyan-300/40 bg-cyan-400/15 px-2 py-0.5 text-[9.5px] font-bold tracking-[0.14em] text-cyan-200 uppercase"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            60 FPS
          </span>
          <span className="truncate text-xs font-semibold text-cyan-100">
            {animation.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleTogglePlayPause}
            aria-label={paused ? 'Resume animation' : 'Pause animation'}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-300/35 bg-cyan-400/12 px-2.5 py-1 text-[10.5px] font-semibold text-cyan-100 transition-colors hover:bg-cyan-400/22"
          >
            {paused ? (
              <>
                <Play className="h-3 w-3" aria-hidden="true" />
                <span>Resume</span>
              </>
            ) : (
              <>
                <Pause className="h-3 w-3" aria-hidden="true" />
                <span>Pause</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleReplay}
            aria-label="Replay animation"
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/15 bg-white/8 px-2.5 py-1 text-[10.5px] font-semibold text-slate-100 transition-colors hover:border-cyan-300/40 hover:bg-white/15"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>Replay</span>
          </button>
        </div>
      </div>

      <iframe
        ref={iframeRef}
        title={animation.title}
        sandbox="allow-scripts"
        srcDoc={animationHtml}
        className="w-full h-72 rounded-xl border border-cyan-500/30 bg-slate-950"
      />
    </div>
  );
}

/**
 * Splits markdown so a Wikimedia Commons diagram card can be inserted directly below the
 * first heading (`#`, `##`, `###`).
 */
function splitAfterFirstHeading(markdown: string): { before: string; after: string; hasHeading: boolean } {
  const match = markdown.match(/^(?:[^\n]*\n)*?#{1,3}[ \t]+[^\n]*(?:\n|$)/);
  if (!match || match.index === undefined) {
    return { before: '', after: markdown, hasHeading: false };
  }
  const splitIdx = match.index + match[0].length;
  return {
    before: markdown.slice(0, splitIdx),
    after: markdown.slice(splitIdx),
    hasHeading: true,
  };
}

/**
 * Cleans an AI message by stripping <EXAM_PAGE> wrapper tags, <SACHU_ANIMATION> HTML5 canvas blocks,
 * Mermaid diagram blocks, and formatting syntax so strict-context quiz generation receives pure subject text.
 */
export function stripExamAndMermaidForQuiz(text: string): string {
  return text
    .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*?<\/SACHU_ANIMATION>/gi, '\n')
    .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*$/gi, '\n')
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
      .replace(/\b(?:for\s+mbbs|for\s+university(?:\s+exam)?|for\s+exam|mbbs|university\s+exam|with\s+(?:image\s+and\s+)?animation|with\s+diagrams?|and\s+diagrams?|in\s+detail|please|thank\s*you)\b/gi, ' ')
      .replace(/^(?:on|about|of|regarding|for|the)\s+/i, '')
      .replace(/[?.!,]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanedFromPrompt.length >= 3) {
      return cleanedFromPrompt.slice(0, 80);
    }
  }

  const withoutMermaidAndTags = assistantText
    .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*?<\/SACHU_ANIMATION>/gi, '')
    .replace(/<SACHU_ANIMATION\b[^>]*>[\s\S]*$/gi, '')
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
  if (/<SACHU_ANIMATION\b/i.test(text)) return true;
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
            ? 'my-3 rounded-2xl border border-cyan-300/25 bg-[#070E17]/90 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.4)]'
            : 'my-3 space-y-2'
        }
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-[0.18em] text-cyan-300/95 uppercase">
            {isExam ? 'Verified Anatomical Diagrams' : 'Verified Diagram Reference'}
          </span>
          <span className="text-[10px] text-slate-400">Tap to zoom</span>
        </div>
        <div className={`grid gap-2.5 ${visibleImages.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {visibleImages.slice(0, 2).map((img, idx) => {
            const imgKey = img.thumbnailUrl || img.fullUrl;
            return (
              <button
                key={`${imgKey}-${idx}`}
                type="button"
                onClick={() => onZoomImage?.(img)}
                className="group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border border-cyan-300/30 bg-white p-2 text-left shadow-sm transition-all hover:border-cyan-400 hover:shadow-[0_0_20px_rgba(34,211,238,0.22)]"
              >
                <div className="flex h-36 w-full items-center justify-center overflow-hidden rounded-lg bg-white">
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
                    className="max-h-full w-auto object-contain transition-transform duration-200 group-hover:scale-105"
                  />
                </div>
                <div className="mt-1.5 line-clamp-2 border-t border-slate-200 pt-1 text-[10.5px] font-medium leading-tight text-slate-700">
                  {img.title}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const { cleanText, animations } = extractInteractiveAnimations(text);
  const { pages, preamble, epilogue } = parseExamPages(cleanText);

  if (pages.length > 0) {
    let diagramRendered = false;

    return (
      <div className="sachu-markdown space-y-3 text-[13.5px] leading-relaxed text-slate-100 sm:text-sm">
        {preamble && (
          <div className="space-y-2">{renderMarkdownContent(preamble, messageId, onZoomSvg)}</div>
        )}

        {pages.map((p) => {
          const shouldAttachDiagramInside = visibleImages.length > 0 && !diagramRendered;
          if (shouldAttachDiagramInside) {
            diagramRendered = true;
          }
          const pageParts = shouldAttachDiagramInside
            ? splitAfterFirstHeading(p.content)
            : null;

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
                {shouldAttachDiagramInside && pageParts ? (
                  <div className="space-y-2">
                    {pageParts.hasHeading && pageParts.before && (
                      <>{renderMarkdownContent(pageParts.before, messageId, onZoomSvg)}</>
                    )}
                    {renderDiagramsStrip(true)}
                    {renderMarkdownContent(pageParts.after, messageId, onZoomSvg)}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {renderMarkdownContent(p.content, messageId, onZoomSvg)}
                  </div>
                )}
              </section>
            </div>
          );
        })}

        {!diagramRendered && renderDiagramsStrip(true)}

        {epilogue && (
          <div className="space-y-2">{renderMarkdownContent(epilogue, messageId, onZoomSvg)}</div>
        )}

        {animations.map((anim) => (
          <InteractiveAnimationCard key={`${messageId}-${anim.id}`} animation={anim} />
        ))}
      </div>
    );
  }

  const parts = visibleImages.length > 0 ? splitAfterFirstHeading(cleanText) : null;

  return (
    <div className="sachu-markdown space-y-2 text-[13.5px] leading-relaxed text-slate-100 sm:text-sm">
      {parts ? (
        <>
          {parts.hasHeading && parts.before && renderMarkdownContent(parts.before, messageId, onZoomSvg)}
          {renderDiagramsStrip(false)}
          {parts.after && renderMarkdownContent(parts.after, messageId, onZoomSvg)}
        </>
      ) : (
        renderMarkdownContent(cleanText, messageId, onZoomSvg)
      )}
      {animations.map((anim) => (
        <InteractiveAnimationCard key={`${messageId}-${anim.id}`} animation={anim} />
      ))}
    </div>
  );
}
