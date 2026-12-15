/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, Suspense, lazy, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Loader2 } from 'lucide-react';
import { Header } from './components/Header';
import { Navigation } from './components/Navigation';
import { ItineraryView } from './components/ItineraryView';
import { LoginGuard } from './components/LoginGuard';

import { TripProvider } from './context/TripContext';

const InfoView = lazy(() => import('./components/InfoView').then(m => ({ default: m.InfoView })));
const BudgetView = lazy(() => import('./components/BudgetView').then(m => ({ default: m.BudgetView })));
const GuideModal = lazy(() => import('./components/GuideModal').then(m => ({ default: m.GuideModal })));

type Tab = 'itinerary' | 'info' | 'budget';

const TabLoadingFallback = () => (
  <div className="flex flex-col items-center justify-center py-24 gap-3 text-zinc-400">
    <Loader2 className="w-6 h-6 animate-spin text-primary" />
    <span className="text-[10px] font-black uppercase tracking-[0.2em]">載入中...</span>
  </div>
);

export default function App() {
  const [activeTab, setActiveTab] = useState<Tab>('itinerary');
  const [guideState, setGuideState] = useState<{ isOpen: boolean; title: string; query: string }>({
    isOpen: false,
    title: '',
    query: ''
  });

  const openGuide = useCallback((title: string, query: string) => {
    setGuideState({ isOpen: true, title, query });
  }, []);

  const closeGuide = useCallback(() => {
    setGuideState(prev => ({ ...prev, isOpen: false }));
  }, []);

  return (
    <LoginGuard>
      <TripProvider>
        <div className="flex flex-col min-h-screen bg-bg-dark text-zinc-800 font-sans selection:bg-primary selection:text-white">
          <Header />
          
          <main className="flex-1 max-w-lg mx-auto w-full relative">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              >
                <Suspense fallback={<TabLoadingFallback />}>
                  {activeTab === 'itinerary' && <ItineraryView onOpenGuide={openGuide} />}
                  {activeTab === 'info' && <InfoView />}
                  {activeTab === 'budget' && <BudgetView />}
                </Suspense>
              </motion.div>
            </AnimatePresence>
          </main>

          <Navigation activeTab={activeTab} setActiveTab={setActiveTab} />
          
          {guideState.isOpen && (
            <Suspense fallback={null}>
              <GuideModal 
                isOpen={guideState.isOpen} 
                onClose={closeGuide} 
                title={guideState.title} 
                query={guideState.query} 
              />
            </Suspense>
          )}

          {/* Offline inline SVG grain overlay (no external network request) */}
          <div
            className="fixed inset-0 pointer-events-none opacity-[0.02] mix-blend-overlay z-[9999]"
            style={{
              backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`
            }}
          />
        </div>
      </TripProvider>
    </LoginGuard>
  );
}

