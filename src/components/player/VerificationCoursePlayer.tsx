'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { VideoPlayer } from '@/components/player/VideoPlayer';
import { QuizPlayer } from '@/components/player/QuizPlayer';
import { ArticlePlayer } from '@/components/player/ArticlePlayer';
import { LessonTabs, PlayerTab } from '@/components/player/LessonTabs';
import { Icon } from '@/components/ui/Icon';
import { useApp } from '@/context/AppContext';
import confetti from 'canvas-confetti';
import { cleanSectionTitle, generateCurriculumDisplayMap } from '@/lib/course-formatting';

interface VerificationCoursePlayerProps {
  course: any;
  verificationToken: string;
}

export function VerificationCoursePlayer({
  course,
  verificationToken
}: VerificationCoursePlayerProps) {
  const { showToast } = useApp();

  const allSections = course?.sections || [];
  const allLessons = useMemo(
    () => allSections.flatMap((s: any) => s.lessons || []),
    [allSections]
  );

  const [activeLessonId, setActiveLessonId] = useState<string>(allLessons[0]?.id || '');
  const [expandedSectionIds, setExpandedSectionIds] = useState<string[]>(() =>
    allSections.map((s: any) => s.id)
  );
  const [completedLessonIds, setCompletedLessonIds] = useState<string[]>([]);
  const [playerTab, setPlayerTab] = useState<PlayerTab>('overview');
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isMobileCurriculumOpen, setIsMobileCurriculumOpen] = useState(false);
  const [openResourceMenuId, setOpenResourceMenuId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [autoPlayNextEnabled, setAutoPlayNextEnabled] = useState(true);
  const [shouldAutoPlay, setShouldAutoPlay] = useState(false);
  const [activeMediaMode, setActiveMediaMode] = useState<'VIDEO' | 'TEXT' | 'QUIZ' | 'PDF' | null>(null);
  const [mobileSectionTab, setMobileSectionTab] = useState<'CURRICULUM' | 'OVERVIEW'>('CURRICULUM');

  const progressPercent = allLessons.length > 0
    ? Math.min(100, Math.round((completedLessonIds.length / allLessons.length) * 100))
    : 0;

  useEffect(() => {
    const handleDocumentClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.resource-dropdown-container')) {
        setOpenResourceMenuId(null);
      }
    };
    document.addEventListener('click', handleDocumentClick);
    return () => document.removeEventListener('click', handleDocumentClick);
  }, []);

  const downloadArticleAsDoc = (title: string, content: string) => {
    if (!content || !content.trim()) return;
    const cleanTitle = (title || 'Lecture Notes').trim();
    const docHtml = `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
<head><meta charset='utf-8'><title>${cleanTitle}</title>
<style>body{font-family:'Calibri','Segoe UI','Arial',sans-serif;font-size:11pt;line-height:1.6;color:#1f2937;margin:0;padding:32px;}h1{color:#0f172a;font-size:20pt;font-weight:bold;border-bottom:2px solid #3b82f6;padding-bottom:8px;margin-bottom:8px;}.content{font-size:11.5pt;line-height:1.75;color:#334155;}</style></head>
<body><h1>${cleanTitle}</h1><hr style="border:none;border-top:1px solid #e2e8f0;margin-bottom:20px;"/><div class="content">${content
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n\n/g, '<br/><br/>')
      .replace(/\n/g, '<br/>')}</div></body></html>`;

    const blob = new Blob(['\ufeff', docHtml], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeFilename = cleanTitle.replace(/[^a-zA-Z0-9_\-\s]/g, '').trim().replace(/\s+/g, '_');
    a.download = `${safeFilename || 'Lecture'}_Notes.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const lessonDisplayMap = useMemo(() => generateCurriculumDisplayMap(allSections), [allSections]);
  const activeLesson = allLessons.find((l: any) => l.id === activeLessonId) || allLessons[0] || null;
  const activeSection =
    allSections.find((s: any) => s.lessons?.some((l: any) => l.id === activeLesson?.id)) ||
    allSections[0] ||
    null;

  useEffect(() => {
    setActiveMediaMode(null);
    if (activeSection?.id) {
      setExpandedSectionIds((prev) =>
        prev.includes(activeSection.id) ? prev : [...prev, activeSection.id]
      );
    }
  }, [activeLessonId, activeSection?.id]);

  const hasValidVideo = Boolean(
    activeLesson?.videoUrl &&
    !activeLesson.videoUrl.startsWith('blob:') &&
    activeLesson.videoUrl.trim().length > 0
  );

  const hasQuizQuestions = useMemo(() => {
    if (!activeLesson?.quizData) return false;
    try {
      const q =
        typeof activeLesson.quizData === 'string'
          ? JSON.parse(activeLesson.quizData)
          : activeLesson.quizData;
      return Array.isArray(q?.questions) && q.questions.length > 0;
    } catch {
      return false;
    }
  }, [activeLesson?.quizData]);

  const hasArticleContent = Boolean(
    activeLesson?.content && activeLesson.content.trim().length > 0
  );

  const hasPdfContent = Boolean(
    activeLesson?.pdfUrl && activeLesson.pdfUrl.trim().length > 0
  );

  const effectiveLessonType = useMemo<'VIDEO' | 'TEXT' | 'QUIZ' | 'PDF'>(() => {
    if (hasValidVideo) {
      if (activeMediaMode === 'QUIZ' && hasQuizQuestions) return 'QUIZ';
      return 'VIDEO';
    }
    if (activeMediaMode) return activeMediaMode;
    if (activeLesson?.type === 'QUIZ' || hasQuizQuestions) return 'QUIZ';
    if (activeLesson?.type === 'TEXT' || hasArticleContent) return 'TEXT';
    if (activeLesson?.type === 'PDF' || hasPdfContent) return 'PDF';
    return (activeLesson?.type as any) || 'VIDEO';
  }, [activeMediaMode, activeLesson, hasValidVideo, hasQuizQuestions, hasArticleContent, hasPdfContent]);

  const isCurrentFinalAssignment = useMemo(() => {
    if (!activeLesson) return false;
    const isExplicit = Boolean(
      activeLesson.isFinalAssignment ||
      (activeLesson.type === 'QUIZ' &&
        /final\s*(assignment|assessment|exam|test|quiz)/i.test(activeLesson.title || ''))
    );
    if (isExplicit) return true;
    if (activeLesson.type === 'QUIZ' || activeLesson.quizData) {
      const allQuizzes = allLessons.filter((l: any) => l.type === 'QUIZ' || l.quizData);
      const isLastQuiz =
        allQuizzes.length > 0 && allQuizzes[allQuizzes.length - 1].id === activeLesson.id;
      const isLastLesson =
        allLessons.length > 0 && allLessons[allLessons.length - 1].id === activeLesson.id;
      return isLastQuiz || isLastLesson;
    }
    return false;
  }, [activeLesson, allLessons]);

  const currentIndex = allLessons.findIndex((l: any) => l.id === activeLesson?.id);
  const isCurrentCompleted = activeLesson?.id
    ? completedLessonIds.includes(activeLesson.id)
    : false;

  const totalCourseDurationFormatted = useMemo(() => {
    let totalMinutes = 0;
    allLessons.forEach((les: any) => {
      if (les.duration) {
        const parts = String(les.duration).split(':');
        if (parts.length === 2) {
          totalMinutes += parseInt(parts[0], 10) || 0;
        } else if (parts.length === 3) {
          totalMinutes +=
            (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
        } else {
          totalMinutes += parseInt(String(les.duration), 10) || 10;
        }
      } else {
        totalMinutes += 15;
      }
    });
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours > 0) {
      return `${hours} hr ${mins > 0 ? `${mins} min` : ''} total`;
    }
    return `${mins} min total`;
  }, [allLessons]);

  const filteredSections = useMemo(() => {
    if (!searchQuery.trim()) return allSections;
    const q = searchQuery.toLowerCase().trim();
    return allSections
      .map((sec: any) => {
        const matchedLessons = (sec.lessons || []).filter((l: any) => {
          const itemInfo = lessonDisplayMap.get(l.id);
          const sTitle = itemInfo?.sidebarTitle || l.title || '';
          return (
            (l.title && l.title.toLowerCase().includes(q)) ||
            sTitle.toLowerCase().includes(q) ||
            (sec.title && sec.title.toLowerCase().includes(q))
          );
        });
        return { ...sec, lessons: matchedLessons };
      })
      .filter((sec: any) => sec.lessons && sec.lessons.length > 0);
  }, [allSections, searchQuery, lessonDisplayMap]);

  const toggleSection = (id: string) => {
    setExpandedSectionIds((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const handleSelectLesson = (lessonId: string, autoPlay = false) => {
    setShouldAutoPlay(autoPlay);
    setActiveLessonId(lessonId);
    const targetSection = allSections.find((sec: any) =>
      (sec.lessons || []).some((l: any) => l.id === lessonId)
    );
    if (targetSection) {
      setExpandedSectionIds((prev) =>
        prev.includes(targetSection.id) ? prev : [...prev, targetSection.id]
      );
    }
  };

  const handleNextLesson = () => {
    if (currentIndex < allLessons.length - 1) {
      handleSelectLesson(allLessons[currentIndex + 1].id, true);
    }
  };

  const handlePrevLesson = () => {
    if (currentIndex > 0) {
      handleSelectLesson(allLessons[currentIndex - 1].id, false);
    }
  };

  const handleMarkLocalComplete = (lessonId?: string) => {
    const id = lessonId || activeLesson?.id;
    if (!id) return;
    setCompletedLessonIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const handleToggleLocalComplete = (lessonId?: string) => {
    const id = lessonId || activeLesson?.id;
    if (!id) return;
    setCompletedLessonIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleVideoEnded = () => {
    if (activeLesson?.id) handleMarkLocalComplete(activeLesson.id);
    if (autoPlayNextEnabled && currentIndex < allLessons.length - 1) {
      const nextLesson = allLessons[currentIndex + 1];
      handleSelectLesson(nextLesson.id, true);
    } else if (currentIndex >= allLessons.length - 1) {
      showToast({
        title: 'Course Review Complete',
        description: 'All lectures in this curriculum have been played.',
        type: 'success'
      });
    }
  };

  const handleQuizAdvance = () => {
    if (activeLesson?.id) handleMarkLocalComplete(activeLesson.id);
    if (currentIndex < allLessons.length - 1) {
      handleSelectLesson(allLessons[currentIndex + 1].id, true);
    }
  };

  const handleArticleAdvance = () => {
    if (activeLesson?.id) handleMarkLocalComplete(activeLesson.id);
    if (currentIndex < allLessons.length - 1) {
      setTimeout(() => {
        handleSelectLesson(allLessons[currentIndex + 1].id, true);
      }, 300);
    }
  };

  const activeLessonHasPdf = Boolean(
    activeLesson?.pdfUrl && activeLesson.pdfUrl.trim().length > 0
  );
  const activeLessonHasFile = Boolean(
    activeLesson?.fileUrl && activeLesson.fileUrl.trim().length > 0
  );
  const activeLessonHasArticleDoc = Boolean(
    activeLesson?.content && activeLesson.content.trim().length > 0
  );
  const activeLessonCustomResources: any[] = Array.isArray(activeLesson?.resourcesList)
    ? activeLesson.resourcesList
    : [];
  const activeLessonHasResources =
    activeLessonHasPdf ||
    activeLessonHasFile ||
    activeLessonHasArticleDoc ||
    activeLessonCustomResources.length > 0;

  const activeResources = [
    ...(activeLessonHasArticleDoc
      ? [{ name: `${activeLesson.title} (Study Notes .doc)`, url: '#doc', isDocArticle: true }]
      : []),
    ...activeLessonCustomResources.map((r: any) => ({
      name: r.name,
      url: r.url,
      type: r.type,
      size: r.sizeBytes ? `${Math.round(r.sizeBytes / 1024)} KB` : undefined
    })),
    ...(activeLessonCustomResources.length === 0 && activeLessonHasPdf
      ? [{ name: `${activeLesson.title} (PDF Handout)`, url: activeLesson.pdfUrl }]
      : []),
    ...(activeLessonCustomResources.length === 0 && activeLessonHasFile
      ? [{ name: `${activeLesson.title} (Resource File)`, url: activeLesson.fileUrl }]
      : [])
  ];

  return (
    <div className="bg-[#1c1d1f] text-white min-h-screen lg:h-screen lg:overflow-hidden flex flex-col overflow-x-hidden antialiased font-sans">
      {/* 1. TOP COURSE PLAYER HEADER */}
      <header className="h-14 bg-[#1c1d1f] text-white px-3 sm:px-5 flex items-center justify-between gap-2 border-b border-[#2d2f31] shrink-0 z-30 select-none">
        <div className="flex items-center gap-2 sm:gap-3.5 min-w-0 flex-1">
          <Link
            href="/"
            className="flex items-center gap-2 text-xs font-extrabold text-white hover:opacity-90 transition-opacity py-1 px-1 rounded shrink-0"
          >
            <img src="/logo.png" alt="Morena Teach" className="h-7 w-auto object-contain" />
            <span className="hidden sm:inline tracking-tight">Morena Teach</span>
          </Link>

          <div className="h-4 w-[1px] bg-slate-700 shrink-0" />

          <div className="flex items-center gap-2 min-w-0 flex-1">
            <h1
              className="text-xs sm:text-sm font-bold text-white truncate"
              title={course?.title}
            >
              {course?.title || 'Course Player'}
            </h1>
            <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold tracking-wide uppercase shrink-0 border border-emerald-500/30">
              <Icon name="verified" size={12} fill />
              <span>Course Verification Access</span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded bg-white/5 border border-white/10 text-xs font-semibold text-slate-200">
            <div className="w-5 h-5 rounded-full border-2 border-indigo-400 flex items-center justify-center text-[9px] font-mono text-indigo-300 font-bold shrink-0">
              {progressPercent}%
            </div>
            <span className="hidden lg:inline">
              {completedLessonIds.length}/{allLessons.length} Checked
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                setIsMobileCurriculumOpen(true);
              } else {
                setIsSidebarOpen(!isSidebarOpen);
              }
            }}
            className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded text-xs font-bold transition-colors cursor-pointer ${
              isSidebarOpen
                ? 'bg-white/15 text-white'
                : 'text-slate-300 hover:text-white hover:bg-white/10'
            }`}
            title="Toggle Course content sidebar"
          >
            <Icon name="view_sidebar" size={16} />
            <span className="lg:hidden">Lectures ({allLessons.length})</span>
            <span className="hidden lg:inline">Course content</span>
          </button>
        </div>
      </header>

      {/* 2. MAIN BODY */}
      <div className="flex flex-1 flex-col lg:flex-row lg:overflow-hidden lg:h-[calc(100vh-56px)] bg-[#f7f9fa]">
        {/* Left Column: Video Theater + Navigation + Overview Tabs */}
        <div className="flex-1 flex flex-col lg:h-full lg:overflow-y-auto bg-white min-w-0">
          {/* 2A. CINEMA THEATER STAGE */}
          <div
            className={`w-full bg-black flex items-center justify-center relative shrink-0 ${
              effectiveLessonType === 'QUIZ' ||
              effectiveLessonType === 'TEXT' ||
              effectiveLessonType === 'PDF'
                ? 'min-h-[340px] sm:min-h-[480px] py-4 sm:py-10 px-2 sm:px-4 bg-slate-950'
                : 'aspect-video sm:aspect-auto sm:min-h-[380px] md:min-h-[460px] lg:min-h-[520px] lg:max-h-[78vh]'
            }`}
          >
            {effectiveLessonType === 'QUIZ' ? (
              <div className="w-full max-w-4xl p-2 sm:p-4 my-2">
                <QuizPlayer
                  key={activeLesson?.id}
                  title={
                    activeLesson?.title ||
                    (isCurrentFinalAssignment ? 'Final Assessment' : 'Lecture Quiz')
                  }
                  lessonId={activeLesson?.id}
                  quizData={activeLesson?.quizData}
                  isFinalAssignment={isCurrentFinalAssignment}
                  skipServerSubmit={true}
                  onPass={() => handleMarkLocalComplete(activeLesson?.id)}
                  onPassResult={() => {
                    if (isCurrentFinalAssignment) {
                      confetti({ particleCount: 120, spread: 80, origin: { y: 0.5 } });
                    }
                  }}
                  onAutoAdvanceNext={handleQuizAdvance}
                />
              </div>
            ) : effectiveLessonType === 'TEXT' || effectiveLessonType === 'PDF' ? (
              <div className="w-full max-w-4xl p-4 sm:p-6 my-4">
                <ArticlePlayer
                  title={activeLesson?.title || 'Lecture Guide'}
                  lessonId={activeLesson?.id}
                  type={effectiveLessonType === 'PDF' ? 'PDF' : 'TEXT'}
                  content={activeLesson?.content}
                  pdfUrl={activeLesson?.pdfUrl}
                  fileUrl={activeLesson?.fileUrl}
                  allowDownload={false}
                  verificationToken={verificationToken}
                  duration={activeLesson?.duration}
                  isCompleted={isCurrentCompleted}
                  hasNextLesson={currentIndex < allLessons.length - 1}
                  nextLessonTitle={
                    currentIndex < allLessons.length - 1
                      ? lessonDisplayMap.get(allLessons[currentIndex + 1].id)?.underPlayerTitle ||
                        allLessons[currentIndex + 1].title
                      : undefined
                  }
                  onComplete={handleArticleAdvance}
                />
              </div>
            ) : (
              <div className="w-full max-w-[1280px] aspect-video max-h-[78vh] mx-auto flex items-center justify-center relative">
                <VideoPlayer
                  key={activeLesson?.id}
                  title={activeLesson?.title || course?.title || 'Lecture Video'}
                  videoUrl={hasValidVideo ? activeLesson?.videoUrl : null}
                  lessonId={activeLesson?.id || undefined}
                  thumbnail={course?.thumbnail || ''}
                  duration={activeLesson?.duration || '10:00'}
                  isFree={true}
                  verificationToken={verificationToken}
                  autoPlay={shouldAutoPlay}
                  onLessonComplete={() => handleMarkLocalComplete(activeLesson?.id)}
                  onVideoEnded={handleVideoEnded}
                />
              </div>
            )}
          </div>

          {/* 2B. UNDER-PLAYER NAVIGATION BAR */}
          <div className="px-3 sm:px-8 py-3 bg-[#f7f9fa] border-b border-[#d1d7dc] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 shrink-0">
            <div className="order-1 sm:order-2 text-left sm:text-center min-w-0 sm:flex-1 px-0 sm:px-2">
              <span className="text-xs sm:text-sm font-extrabold text-[#2d2f31] line-clamp-1 block">
                {lessonDisplayMap.get(activeLesson?.id)?.underPlayerTitle ||
                  activeLesson?.title ||
                  'Lecture'}
              </span>
              <span className="text-[11px] text-slate-500 font-medium block truncate">
                {activeLesson?.duration ||
                  (lessonDisplayMap.get(activeLesson?.id)?.isArticle ? 'Article' : '10:00')}{' '}
                •{' '}
                {activeSection
                  ? `Module ${allSections.indexOf(activeSection) + 1}: ${cleanSectionTitle(
                      activeSection.title,
                      allSections.indexOf(activeSection) + 1
                    )}`
                  : 'Curriculum'}
              </span>
            </div>

            <div className="order-2 sm:order-1 flex items-center justify-between sm:justify-start gap-2">
              <button
                type="button"
                disabled={currentIndex <= 0}
                onClick={handlePrevLesson}
                className="flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded border border-[#d1d7dc] bg-white text-xs font-bold text-[#2d2f31] hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors shadow-2xs"
              >
                <Icon name="arrow_back" size={14} />
                <span>Prev</span>
              </button>

              <button
                type="button"
                disabled={currentIndex >= allLessons.length - 1}
                onClick={handleNextLesson}
                className="sm:hidden flex items-center gap-1 px-3 py-1.5 rounded bg-[#2d2f31] hover:bg-black text-white text-xs font-bold disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors shadow-2xs"
              >
                <span>Next</span>
                <Icon name="arrow_forward" size={14} />
              </button>
            </div>

            <div className="order-3 flex items-center flex-wrap gap-1.5 sm:gap-2">
              {activeLessonHasResources && (
                <div className="relative resource-dropdown-container">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenResourceMenuId(
                        openResourceMenuId === 'active_under_player' ? null : 'active_under_player'
                      );
                    }}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-bold transition-all cursor-pointer shadow-2xs ${
                      openResourceMenuId === 'active_under_player'
                        ? 'bg-amber-100 border-amber-300 text-amber-900 shadow-xs'
                        : 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-900'
                    }`}
                  >
                    <span className="text-sm">📁</span>
                    <span>Resources</span>
                    <Icon
                      name={
                        openResourceMenuId === 'active_under_player'
                          ? 'expand_less'
                          : 'expand_more'
                      }
                      size={14}
                    />
                  </button>

                  {openResourceMenuId === 'active_under_player' && (
                    <div className="absolute right-0 top-full mt-1.5 w-64 bg-white rounded-xl shadow-2xl border border-[#d1d7dc] p-2 space-y-1 z-50 text-left">
                      <div className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400 border-b border-slate-100 mb-1 flex items-center justify-between">
                        <span>Lecture Resources</span>
                        <span>📁</span>
                      </div>

                      {activeLessonHasArticleDoc && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            downloadArticleAsDoc(activeLesson.title, activeLesson.content);
                          }}
                          className="w-full text-left p-2 text-xs text-slate-800 hover:text-blue-700 hover:bg-blue-50/70 rounded-lg font-semibold flex items-center gap-2.5 cursor-pointer transition-colors"
                        >
                          <span className="text-base leading-none">📝</span>
                          <div className="flex-1 min-w-0">
                            <div className="truncate font-bold text-slate-900">
                              Download Article (.doc)
                            </div>
                            <div className="text-[10px] text-slate-500 font-normal">
                              Lecture study notes
                            </div>
                          </div>
                          <Icon name="download" size={14} className="text-slate-400 shrink-0" />
                        </button>
                      )}

                      {activeLessonCustomResources.length > 0
                        ? activeLessonCustomResources.map((res: any) => (
                            <a
                              key={res.id}
                              href={res.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="w-full text-left p-2 text-xs text-slate-800 hover:text-indigo-700 hover:bg-indigo-50/70 rounded-lg font-semibold flex items-center gap-2.5 cursor-pointer transition-colors"
                            >
                              <span className="text-base leading-none">📎</span>
                              <div className="flex-1 min-w-0">
                                <div className="truncate font-bold text-slate-900">{res.name}</div>
                                <div className="text-[10px] text-slate-500 font-normal">
                                  Reference Resource
                                </div>
                              </div>
                              <Icon
                                name="open_in_new"
                                size={14}
                                className="text-slate-400 shrink-0"
                              />
                            </a>
                          ))
                        : activeLessonHasPdf && (
                            <a
                              href={activeLesson.pdfUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="w-full text-left p-2 text-xs text-slate-800 hover:text-rose-700 hover:bg-rose-50/70 rounded-lg font-semibold flex items-center gap-2.5 cursor-pointer transition-colors"
                            >
                              <span className="text-base leading-none">📑</span>
                              <div className="flex-1 min-w-0">
                                <div className="truncate font-bold text-slate-900">
                                  View PDF Handout
                                </div>
                                <div className="text-[10px] text-slate-500 font-normal">
                                  Slides &amp; reference guide
                                </div>
                              </div>
                              <Icon
                                name="open_in_new"
                                size={14}
                                className="text-slate-400 shrink-0"
                              />
                            </a>
                          )}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => handleToggleLocalComplete(activeLesson?.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-bold transition-colors cursor-pointer ${
                  isCurrentCompleted
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                    : 'bg-white text-slate-700 border-[#d1d7dc] hover:bg-slate-100'
                }`}
              >
                <Icon
                  name={isCurrentCompleted ? 'check_circle' : 'radio_button_unchecked'}
                  size={15}
                  fill={isCurrentCompleted}
                  className={isCurrentCompleted ? 'text-emerald-600' : 'text-slate-400'}
                />
                <span>{isCurrentCompleted ? 'Checked' : 'Mark checked'}</span>
              </button>

              <button
                type="button"
                onClick={() => setAutoPlayNextEnabled((prev) => !prev)}
                className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-semibold transition-colors cursor-pointer ${
                  autoPlayNextEnabled
                    ? 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'
                    : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <Icon
                  name={autoPlayNextEnabled ? 'play_circle' : 'pause_circle'}
                  size={15}
                  className={autoPlayNextEnabled ? 'text-purple-600' : 'text-slate-400'}
                />
                <span>Autoplay {autoPlayNextEnabled ? 'ON' : 'OFF'}</span>
              </button>

              <button
                type="button"
                disabled={currentIndex >= allLessons.length - 1}
                onClick={handleNextLesson}
                className="hidden sm:flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-[#2d2f31] hover:bg-black text-white text-xs font-bold disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors shadow-2xs"
              >
                <span>Next</span>
                <Icon name="arrow_forward" size={14} />
              </button>
            </div>
          </div>

          {/* 2B-MOBILE. MOBILE CURRICULUM / OVERVIEW SWITCHER (< lg) */}
          <div className="lg:hidden border-b border-[#d1d7dc] bg-white px-3 pt-2 flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileSectionTab('CURRICULUM')}
              className={`flex-1 py-2.5 text-xs font-extrabold border-b-2 transition-colors cursor-pointer ${
                mobileSectionTab === 'CURRICULUM'
                  ? 'border-[#2d2f31] text-[#2d2f31]'
                  : 'border-transparent text-slate-500'
              }`}
            >
              Lectures ({allLessons.length})
            </button>
            <button
              type="button"
              onClick={() => setMobileSectionTab('OVERVIEW')}
              className={`flex-1 py-2.5 text-xs font-extrabold border-b-2 transition-colors cursor-pointer ${
                mobileSectionTab === 'OVERVIEW'
                  ? 'border-[#2d2f31] text-[#2d2f31]'
                  : 'border-transparent text-slate-500'
              }`}
            >
              Overview &amp; Resources
            </button>
          </div>

          {/* Mobile Inline Curriculum List (< lg when CURRICULUM tab selected) */}
          {mobileSectionTab === 'CURRICULUM' && (
            <div className="lg:hidden bg-white divide-y divide-[#d1d7dc] pb-8">
              <div className="px-4 py-2.5 bg-[#f7f9fa] text-[11px] text-slate-600 font-semibold flex items-center justify-between">
                <span>
                  {allSections.length} modules • {allLessons.length} lectures
                </span>
                <span>{totalCourseDurationFormatted}</span>
              </div>
              {allSections.map((sec: any, sIdx: number) => {
                const isExpanded = expandedSectionIds.includes(sec.id);
                const secLessons = sec.lessons || [];
                const secCompletedCount = secLessons.filter((l: any) =>
                  completedLessonIds.includes(l.id)
                ).length;

                return (
                  <div key={`mob-${sec.id}`}>
                    <button
                      type="button"
                      onClick={() => toggleSection(sec.id)}
                      className="w-full px-4 py-3 flex justify-between items-start bg-[#f7f9fa] text-left cursor-pointer"
                    >
                      <div className="flex-1 pr-2">
                        <span className="text-[10px] font-extrabold text-slate-500 block uppercase tracking-wider mb-0.5">
                          Module {sIdx + 1}
                        </span>
                        <span className="text-xs font-bold text-[#2d2f31] block leading-snug">
                          {cleanSectionTitle(sec.title, sIdx + 1)}
                        </span>
                        <span className="text-[11px] text-slate-500 mt-0.5 block font-medium">
                          {secCompletedCount} / {secLessons.length} checked
                        </span>
                      </div>
                      <Icon
                        name={isExpanded ? 'expand_less' : 'expand_more'}
                        size={18}
                        className="text-slate-600 mt-0.5"
                      />
                    </button>

                    {isExpanded && (
                      <div className="divide-y divide-[#d1d7dc]/40 bg-white">
                        {secLessons.map((les: any) => {
                          const isCompleted = completedLessonIds.includes(les.id);
                          const isActive = activeLessonId === les.id;
                          const itemInfo = lessonDisplayMap.get(les.id);
                          const isQuizItem =
                            les.type === 'QUIZ' ||
                            (les.quizData && (!les.videoUrl || les.videoUrl.startsWith('blob:'))) ||
                            (itemInfo?.isQuiz ?? false);
                          const isArticleItem =
                            !isQuizItem &&
                            (les.type === 'TEXT' ||
                              (les.content && (!les.videoUrl || les.videoUrl.startsWith('blob:'))) ||
                              (itemInfo?.isArticle ?? false));
                          const isPdfItem =
                            !isQuizItem &&
                            !isArticleItem &&
                            (les.type === 'PDF' ||
                              (les.pdfUrl && (!les.videoUrl || les.videoUrl.startsWith('blob:'))));

                          return (
                            <div
                              key={`mob-les-${les.id}`}
                              onClick={() => {
                                handleSelectLesson(les.id, true);
                                if (typeof window !== 'undefined') {
                                  window.scrollTo({ top: 0, behavior: 'smooth' });
                                }
                              }}
                              className={`p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
                                isActive
                                  ? 'bg-indigo-50/70 border-l-4 border-l-[#2d2f31]'
                                  : 'hover:bg-slate-50'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isCompleted}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  handleToggleLocalComplete(les.id);
                                }}
                                onClick={(e) => e.stopPropagation()}
                                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#2d2f31] focus:ring-0 cursor-pointer shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <span
                                  className={`text-xs block leading-snug ${
                                    isActive
                                      ? 'font-extrabold text-[#2d2f31]'
                                      : 'text-slate-800 font-semibold'
                                  }`}
                                >
                                  {itemInfo?.sidebarTitle || les.title}
                                </span>
                                <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-1">
                                  <Icon
                                    name={
                                      isQuizItem
                                        ? 'quiz'
                                        : isPdfItem
                                        ? 'picture_as_pdf'
                                        : isArticleItem
                                        ? 'article'
                                        : 'movie'
                                    }
                                    size={12}
                                  />
                                  <span>
                                    {les.duration ||
                                      (isQuizItem ? 'Quiz' : isArticleItem ? 'Article' : '10:00')}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 2C. COURSE OVERVIEW & RESOURCES TABS */}
          <div
            id="lesson-tabs-section"
            className={`flex-1 p-4 sm:p-8 max-w-5xl ${
              mobileSectionTab === 'CURRICULUM' ? 'hidden lg:block' : 'block'
            }`}
          >
            <LessonTabs
              courseId={course?.id}
              courseTitle={course?.title}
              courseSubtitle={course?.subtitle}
              courseDescription={course?.description}
              whatYouWillLearn={course?.whatYouWillLearn}
              requirements={course?.requirements}
              targetAudience={course?.targetAudience}
              level={course?.level || 'All Levels'}
              totalLectures={allLessons.length}
              totalDuration={totalCourseDurationFormatted}
              lessonId={activeLesson?.id}
              lessonTitle={
                lessonDisplayMap.get(activeLesson?.id)?.underPlayerTitle ||
                activeLesson?.title ||
                course?.title ||
                'Lecture Details'
              }
              lessonDescription={activeLesson?.description}
              lessonContent={activeLesson?.content}
              instructorName={course?.instructor?.name || 'Faculty Lead'}
              instructorRole={course?.instructor?.title || 'Curriculum Specialist'}
              instructorAvatar={course?.instructor?.avatar || ''}
              instructorBio={course?.instructor?.bio}
              resources={activeResources}
              activeTab={playerTab}
              onTabChange={(tab) => setPlayerTab(tab)}
              readOnlyVerification={true}
            />
          </div>
        </div>

        {/* Floating Quick-Open Tab when Desktop Sidebar Closed */}
        {!isSidebarOpen && (
          <button
            type="button"
            onClick={() => setIsSidebarOpen(true)}
            className="hidden lg:flex fixed right-0 top-1/2 -translate-y-1/2 z-40 bg-[#2d2f31] hover:bg-black text-white px-2.5 py-4 rounded-l-xl text-xs font-bold items-center gap-1.5 shadow-2xl border-l border-t border-b border-white/20 transition-all cursor-pointer"
          >
            <Icon name="chevron_left" size={16} />
            <span className="[writing-mode:vertical-rl] tracking-wider uppercase text-[10px]">
              Course content
            </span>
          </button>
        )}

        {/* 2D. RIGHT SIDEBAR: FULL UNLOCKED CURRICULUM (Desktop) */}
        {isSidebarOpen && (
          <aside className="w-[360px] lg:w-[400px] border-l border-[#d1d7dc] bg-white h-full hidden lg:flex flex-col shrink-0 shadow-xs z-20 select-none">
            <div className="p-4 border-b border-[#d1d7dc] flex items-center justify-between bg-white">
              <span className="font-extrabold text-base text-[#2d2f31]">Course content</span>
              <button
                type="button"
                onClick={() => setIsSidebarOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
              >
                <Icon name="close" size={18} />
              </button>
            </div>

            <div className="px-4 py-2.5 bg-white border-b border-[#d1d7dc]">
              <div className="relative">
                <Icon
                  name="search"
                  size={15}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search course content..."
                  className="w-full pl-8 pr-7 py-1.5 bg-[#f7f9fa] border border-[#d1d7dc] rounded text-xs text-slate-900 focus:outline-none focus:border-[#2d2f31]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <Icon name="close" size={14} />
                  </button>
                )}
              </div>
            </div>

            <div className="px-4 py-2 bg-[#f7f9fa] border-b border-[#d1d7dc] text-[11px] text-slate-500 font-semibold flex items-center justify-between">
              <span>
                {allSections.length} modules • {allLessons.length} lectures
              </span>
              <span>{totalCourseDurationFormatted}</span>
            </div>

            <div className="overflow-y-auto flex-1 divide-y divide-[#d1d7dc]">
              {filteredSections.map((sec: any, sIdx: number) => {
                const isExpanded = expandedSectionIds.includes(sec.id);
                const secLessons = sec.lessons || [];
                const secCompletedCount = secLessons.filter((l: any) =>
                  completedLessonIds.includes(l.id)
                ).length;

                return (
                  <div key={sec.id} className="border-b border-[#d1d7dc]">
                    <button
                      type="button"
                      onClick={() => toggleSection(sec.id)}
                      className="w-full px-4 py-3.5 flex justify-between items-start bg-[#f7f9fa] hover:bg-[#e4e8eb] text-left transition-colors cursor-pointer"
                    >
                      <div className="flex-1 pr-2">
                        <span className="text-[10px] font-extrabold text-slate-500 block uppercase tracking-wider mb-0.5">
                          Module {sIdx + 1}
                        </span>
                        <span className="text-xs font-bold text-[#2d2f31] block leading-snug">
                          {cleanSectionTitle(sec.title, sIdx + 1)}
                        </span>
                        <span className="text-[11px] text-slate-500 mt-1 block font-medium">
                          {secCompletedCount} / {secLessons.length} checked
                        </span>
                      </div>
                      <Icon
                        name={isExpanded ? 'expand_less' : 'expand_more'}
                        size={18}
                        className="text-slate-600 mt-0.5"
                      />
                    </button>

                    {isExpanded && (
                      <div className="divide-y divide-[#d1d7dc]/40 bg-white">
                        {secLessons.map((les: any) => {
                          const isCompleted = completedLessonIds.includes(les.id);
                          const isActive = activeLessonId === les.id;
                          const itemInfo = lessonDisplayMap.get(les.id);
                          const isQuizItem =
                            les.type === 'QUIZ' ||
                            (les.quizData && (!les.videoUrl || les.videoUrl.startsWith('blob:'))) ||
                            (itemInfo?.isQuiz ?? false);
                          const isArticleItem =
                            !isQuizItem &&
                            (les.type === 'TEXT' ||
                              (les.content && (!les.videoUrl || les.videoUrl.startsWith('blob:'))) ||
                              (itemInfo?.isArticle ?? false));
                          const isPdfItem =
                            !isQuizItem &&
                            !isArticleItem &&
                            (les.type === 'PDF' ||
                              (les.pdfUrl && (!les.videoUrl || les.videoUrl.startsWith('blob:'))));

                          return (
                            <div
                              key={les.id}
                              onClick={() => handleSelectLesson(les.id)}
                              className={`p-3 flex items-start gap-3 transition-colors cursor-pointer ${
                                isActive
                                  ? 'bg-[#f7f9fa] border-l-4 border-l-[#2d2f31]'
                                  : 'hover:bg-[#f7f9fa]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isCompleted}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  handleToggleLocalComplete(les.id);
                                }}
                                onClick={(e) => e.stopPropagation()}
                                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#2d2f31] focus:ring-0 cursor-pointer shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <span
                                  className={`text-xs block leading-snug truncate ${
                                    isActive
                                      ? 'font-extrabold text-[#2d2f31]'
                                      : 'text-slate-800 hover:text-black font-semibold'
                                  }`}
                                >
                                  {itemInfo?.sidebarTitle || les.title}
                                </span>
                                <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-1">
                                  <span className="flex items-center gap-1">
                                    <Icon
                                      name={
                                        isQuizItem
                                          ? 'quiz'
                                          : isPdfItem
                                          ? 'picture_as_pdf'
                                          : isArticleItem
                                          ? 'article'
                                          : 'movie'
                                      }
                                      size={12}
                                      className={
                                        isArticleItem ? 'text-amber-600' : 'text-slate-500'
                                      }
                                    />
                                    <span>
                                      {les.duration ||
                                        (isQuizItem ? 'Quiz' : isArticleItem ? 'Article' : '10:00')}
                                    </span>
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}
      </div>

      {/* 3. MOBILE CURRICULUM SLIDE-OVER DRAWER */}
      {isMobileCurriculumOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex justify-end">
          <div className="w-5/6 max-w-sm bg-white h-full overflow-y-auto flex flex-col shadow-2xl border-l border-[#d1d7dc] text-slate-900">
            <div className="p-4 border-b border-[#d1d7dc] flex items-center justify-between bg-white">
              <div>
                <h3 className="text-sm font-bold text-[#2d2f31]">Course content</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {allSections.length} modules • {allLessons.length} lectures
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileCurriculumOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#d1d7dc]">
              {allSections.map((sec: any, sIdx: number) => (
                <div key={sec.id}>
                  <div className="px-4 py-3 bg-[#f7f9fa] text-xs font-bold text-[#2d2f31]">
                    Module {sIdx + 1}: {cleanSectionTitle(sec.title, sIdx + 1)}
                  </div>
                  <div className="divide-y divide-[#d1d7dc]/40">
                    {(sec.lessons || []).map((les: any) => {
                      const isActive = activeLessonId === les.id;
                      const itemInfo = lessonDisplayMap.get(les.id);
                      return (
                        <button
                          key={les.id}
                          type="button"
                          onClick={() => {
                            handleSelectLesson(les.id);
                            setIsMobileCurriculumOpen(false);
                          }}
                          className={`w-full p-3 text-left text-xs flex items-center gap-2 cursor-pointer ${
                            isActive
                              ? 'bg-[#f7f9fa] font-extrabold text-[#2d2f31] border-l-4 border-l-[#2d2f31]'
                              : 'font-semibold text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <Icon name="play_circle" size={15} className="text-slate-500 shrink-0" />
                          <span className="truncate">{itemInfo?.sidebarTitle || les.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
