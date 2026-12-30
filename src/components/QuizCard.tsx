import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, RotateCcw, Target, Volume2, XCircle } from 'lucide-react';
import type { QuizSessionData } from '../types/assistant';

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

export interface ActiveQuizHandle {
  quizId: string;
  getOptions: () => readonly string[];
  submitAnswer: (optionIndex: number) => void;
  stop: () => void;
}

interface QuizCardProps {
  quizId: string;
  quiz: QuizSessionData;
  isActive: boolean;
  onSpeak: (text: string, onEnd?: () => void, allowRelistenAfter?: boolean) => void;
  onRegisterHandle: (handle: ActiveQuizHandle | null) => void;
  onComplete: (score: number, total: number, topic: string) => void;
  onStop: () => void;
}

export function QuizCard({
  quizId,
  quiz,
  isActive,
  onSpeak,
  onRegisterHandle,
  onComplete,
  onStop,
}: QuizCardProps) {
  const total = quiz.questions.length;
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [finished, setFinished] = useState(false);

  const advanceTimerRef = useRef<number | null>(null);
  const spokenQuestionKeyRef = useRef<string>('');
  const scoreRef = useRef(0);
  const selectedRef = useRef<number | null>(null);
  const currentIndexRef = useRef(0);
  const finishedRef = useRef(false);

  useEffect(() => {
    scoreRef.current = score;
  }, [score]);
  useEffect(() => {
    selectedRef.current = selectedIndex;
  }, [selectedIndex]);
  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);
  useEffect(() => {
    finishedRef.current = finished;
  }, [finished]);

  const clearAdvanceTimer = useCallback(() => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearAdvanceTimer(), [clearAdvanceTimer]);

  const speakCurrentQuestion = useCallback(
    (idx: number) => {
      const q = quiz.questions[idx];
      if (!q) return;
      const speech =
        `Question ${idx + 1} of ${total}. ${q.question} ` +
        `Option A: ${q.options[0]}. Option B: ${q.options[1]}. Option C: ${q.options[2]}. Option D: ${q.options[3]}.`;
      // After reading the question, allow hands-free relisten if the user wants to answer by voice
      onSpeak(speech, undefined, true);
    },
    [onSpeak, quiz.questions, total]
  );

  // Speak each new question once when the quiz card is active
  useEffect(() => {
    if (!isActive || finished) return;
    const key = `${quizId}-${currentIndex}`;
    if (spokenQuestionKeyRef.current === key) return;
    spokenQuestionKeyRef.current = key;
    speakCurrentQuestion(currentIndex);
  }, [currentIndex, finished, isActive, quizId, speakCurrentQuestion]);

  const handleSelectOption = useCallback(
    (optionIndex: number) => {
      if (finishedRef.current || selectedRef.current !== null) return;
      const idx = currentIndexRef.current;
      const q = quiz.questions[idx];
      if (!q) return;
      if (optionIndex < 0 || optionIndex > 3) return;

      setSelectedIndex(optionIndex);
      selectedRef.current = optionIndex;

      const isCorrect = optionIndex === q.correctIndex;
      const nextScore = isCorrect ? scoreRef.current + 1 : scoreRef.current;
      setScore(nextScore);
      scoreRef.current = nextScore;

      const feedback = isCorrect
        ? `Correct! ${q.explanation}`
        : `Not quite. The correct answer is Option ${OPTION_LETTERS[q.correctIndex]}, ${q.options[q.correctIndex]}. ${q.explanation}`;

      const isLast = idx >= total - 1;

      const advanceNow = () => {
        clearAdvanceTimer();
        if (isLast) {
          setFinished(true);
          finishedRef.current = true;
          onRegisterHandle(null);
          onComplete(nextScore, total, quiz.topic);
        } else {
          setSelectedIndex(null);
          selectedRef.current = null;
          setCurrentIndex(idx + 1);
          currentIndexRef.current = idx + 1;
        }
      };

      onSpeak(feedback, () => {
        advanceTimerRef.current = window.setTimeout(advanceNow, 650);
      });
      // Safety timer in case TTS callback doesn't fire (e.g., muted / browser restriction)
      advanceTimerRef.current = window.setTimeout(advanceNow, 7500);
    },
    [clearAdvanceTimer, onComplete, onRegisterHandle, onSpeak, quiz.questions, quiz.topic, total]
  );

  // Register imperative handle for hands-free voice answers in App.tsx
  useEffect(() => {
    if (!isActive || finished) {
      onRegisterHandle(null);
      return;
    }
    const handle: ActiveQuizHandle = {
      quizId,
      getOptions: () => quiz.questions[currentIndexRef.current]?.options ?? [],
      submitAnswer: handleSelectOption,
      stop: () => {
        clearAdvanceTimer();
        setFinished(true);
        finishedRef.current = true;
        onRegisterHandle(null);
        onStop();
      },
    };
    onRegisterHandle(handle);
    return () => {
      onRegisterHandle(null);
    };
  }, [clearAdvanceTimer, finished, handleSelectOption, isActive, onRegisterHandle, onStop, quiz.questions, quizId]);

  const handleRestart = () => {
    clearAdvanceTimer();
    spokenQuestionKeyRef.current = '';
    setCurrentIndex(0);
    currentIndexRef.current = 0;
    setSelectedIndex(null);
    selectedRef.current = null;
    setScore(0);
    scoreRef.current = 0;
    setFinished(false);
    finishedRef.current = false;
    onRegisterHandle({
      quizId,
      getOptions: () => quiz.questions[0]?.options ?? [],
      submitAnswer: handleSelectOption,
      stop: () => {
        clearAdvanceTimer();
        setFinished(true);
        finishedRef.current = true;
        onRegisterHandle(null);
        onStop();
      },
    });
  };

  const currentQ = quiz.questions[currentIndex];
  const answered = selectedIndex !== null;

  return (
    <div className="mt-2 rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-4 shadow-[0_0_28px_rgba(34,211,238,0.12)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Target className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
          <span className="truncate text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
            Quiz · {quiz.topic}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span
            className="rounded-md border border-cyan-300/35 bg-cyan-400/15 px-2 py-0.5 text-[11px] font-bold text-cyan-100 tabular-nums"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {score}/{total}
          </span>
          {!finished && isActive && (
            <button
              type="button"
              onClick={() => {
                clearAdvanceTimer();
                setFinished(true);
                finishedRef.current = true;
                onRegisterHandle(null);
                onStop();
              }}
              className="cursor-pointer rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-slate-300 transition-colors hover:bg-white/15 hover:text-white"
            >
              End
            </button>
          )}
        </div>
      </div>

      {finished ? (
        <div className="py-4 text-center">
          <p
            className="text-3xl font-bold text-cyan-200 tabular-nums"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {score}/{total}
          </p>
          <p className="mt-1 text-sm font-medium text-white">
            {score === total
              ? 'Perfect score!'
              : score >= Math.ceil(total * 0.6)
                ? 'Strong performance!'
                : 'Good practice — try another round!'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Topic: {quiz.topic}
          </p>
          <button
            type="button"
            onClick={handleRestart}
            className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-cyan-300/50 bg-cyan-400/15 px-4 py-2 text-xs font-semibold tracking-[0.06em] text-cyan-50 transition-colors hover:bg-cyan-400/25"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Retake Quiz
          </button>
        </div>
      ) : (
        currentQ && (
          <div className="mt-3 space-y-3">
            {/* Progress */}
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="font-medium text-cyan-200/90 tabular-nums">
                Question {currentIndex + 1} of {total}
              </span>
              <button
                type="button"
                onClick={() => speakCurrentQuestion(currentIndex)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-slate-200 transition-colors hover:border-cyan-300/40 hover:text-cyan-100"
              >
                <Volume2 className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                Read Aloud
              </button>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-sky-300 transition-all duration-300"
                style={{ width: `${((currentIndex + (answered ? 1 : 0)) / total) * 100}%` }}
              />
            </div>

            {/* Question */}
            <p className="text-sm font-semibold leading-snug text-white">
              {currentQ.question}
            </p>

            {/* Options */}
            <div className="grid gap-2">
              {currentQ.options.map((opt, idx) => {
                const isSelected = selectedIndex === idx;
                const isCorrectOpt = idx === currentQ.correctIndex;
                let styleClass =
                  'border-white/15 bg-black/45 text-slate-100 hover:border-cyan-300/55 hover:bg-cyan-400/10';
                if (answered) {
                  if (isCorrectOpt) {
                    styleClass =
                      'border-emerald-400/85 bg-emerald-500/20 text-emerald-50 shadow-[0_0_16px_rgba(16,185,129,0.28)]';
                  } else if (isSelected && !isCorrectOpt) {
                    styleClass =
                      'border-rose-400/85 bg-rose-500/20 text-rose-50 shadow-[0_0_16px_rgba(244,63,94,0.28)]';
                  } else {
                    styleClass = 'border-white/10 bg-black/30 text-slate-400 opacity-65';
                  }
                }
                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={answered}
                    onClick={() => handleSelectOption(idx)}
                    className={`flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-[13px] leading-snug transition-all disabled:cursor-default ${styleClass}`}
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold ${
                        answered && isCorrectOpt
                          ? 'border-emerald-300 bg-emerald-400/25 text-emerald-100'
                          : answered && isSelected && !isCorrectOpt
                            ? 'border-rose-300 bg-rose-400/25 text-rose-100'
                            : 'border-cyan-300/35 bg-cyan-400/10 text-cyan-200'
                      }`}
                    >
                      {OPTION_LETTERS[idx]}
                    </span>
                    <span className="min-w-0 flex-1">{opt}</span>
                    {answered && isCorrectOpt && (
                      <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-emerald-300" aria-hidden="true" />
                    )}
                    {answered && isSelected && !isCorrectOpt && (
                      <XCircle className="h-4.5 w-4.5 shrink-0 text-rose-300" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>

            {answered ? (
              <p className="rounded-xl border border-white/10 bg-black/45 px-3 py-2 text-xs leading-relaxed text-slate-200">
                {currentQ.explanation}
              </p>
            ) : (
              <p className="text-[11px] text-slate-400">
                Tap an option or say &ldquo;Option A&rdquo;, &ldquo;B&rdquo;, or the answer aloud.
              </p>
            )}
          </div>
        )
      )}
    </div>
  );
}
