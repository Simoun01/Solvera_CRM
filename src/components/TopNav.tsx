import { PhoneCall } from 'lucide-react';
import type { ScreenId } from '../types';
import { SolveraEmblem } from './SolveraLogo';

interface TopNavProps {
  activeScreen: ScreenId;
  onNavigate: (screen: ScreenId) => void;
  contactsCount: number;
  callsCount: number;
  pendingJobsCount: number;
}

const NAV_ITEMS: Array<{ id: ScreenId; label: string }> = [
  { id: 'find-leads', label: 'Find Leads' },
  { id: 'contacts', label: 'Contact List' },
  { id: 'call', label: 'Call & Record' },
  { id: 'call-log', label: 'Call Log' },
];

export function TopNav({
  activeScreen,
  onNavigate,
  contactsCount,
  callsCount,
  pendingJobsCount,
}: TopNavProps) {
  return (
    <header className="sticky top-0 z-30 bg-[#FFFFFF] border-b border-[#E8DED0]">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3 sm:gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('find-leads')}
          className="flex items-center gap-2 sm:gap-2.5 text-left whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C78F22] rounded-md"
        >
          <SolveraEmblem className="w-7 h-7 sm:w-8 sm:h-8 shrink-0" />
          <span className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#0C2E3E]">
            Solvera
          </span>
        </button>

        {/* Zone 2: 4 single-line text nav links */}
        <nav
          aria-label="Primary console navigation"
          className="flex items-center gap-3 sm:gap-7 overflow-x-auto"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeScreen === item.id;
            const suffix =
              item.id === 'contacts'
                ? ` (${contactsCount})`
                : item.id === 'call-log'
                  ? ` (${callsCount}${pendingJobsCount > 0 ? ` · ${pendingJobsCount} analyzing` : ''})`
                  : '';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-5 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C78F22] ${
                  isActive
                    ? 'text-[#0C2E3E]'
                    : 'text-[#5F6F76] hover:text-[#0C2E3E]'
                }`}
              >
                {item.label}
                {suffix ? (
                  <span className="hidden sm:inline ml-1 text-xs text-[#5F6F76] tabular-nums">
                    {suffix}
                  </span>
                ) : null}
                {isActive ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-[#C78F22]"
                  />
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary CTA */}
        <div className="hidden sm:flex items-center shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('call')}
            className="solvera-primary-btn inline-flex items-center gap-2 px-4 py-2 text-sm rounded-lg whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0C2E3E]"
          >
            <PhoneCall className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>New Call</span>
          </button>
        </div>
      </div>
    </header>
  );
}
