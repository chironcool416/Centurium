'use client';

/**
 * Public homepage. Simple welcome screen with entry points into the
 * functional apps (Digits manual trading, the Operations/analysis view,
 * the Minerva automated bot, the AI Scanner, the Even/Odd bot, and the
 * Backtest page for testing a rule on real past ticks).
 * Doesn't require auth — Header shows Log in / Sign up until the user
 * authenticates from inside one of the apps.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Localize } from '@deriv-com/translations';
import { LineChart, Zap, Shield, Radar, Binary, FlaskConical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Header } from '@/components/custom/header';
import { ThemeToggle } from '@/components/custom/theme-toggle';
import { Footer } from '@/components/custom/footer';
import { SupportButton } from '@/components/custom/support-button';
import { IntroSplash } from '@/components/custom/intro-splash';
import { FaviconIntro } from '@/components/custom/favicon-intro';
import { useDerivWSContext } from '@/components/custom/deriv-ws-provider';
import { useLogoSrc } from '@/components/custom/logo-src-provider';
import { useAppTranslations } from '@/components/custom/i18n-provider';
import { brandDisplay } from '@/lib/fonts';
import { TypewriterHeading } from '@/components/custom/typewriter-heading';

function resolveAppName(): string {
  return process.env.NEXT_PUBLIC_DERIV_APP_NAME?.trim() || 'Deriv Trading';
}

type HomeCardKey = 'digits' | 'robot' | 'minerva' | 'scanner' | 'evenodd' | 'backtest';

/**
 * Premium hover micro-interaction for the two entry cards below.
 *
 * A plain CSS :hover can't dim the *other* card, so the hovered key is
 * tracked in React state and used to compute each card's transform/opacity.
 * The existing `.panel-glow` breathing animation is left completely alone
 * (swapping its keyframes on hover would make the glow jump instead of
 * smoothly intensify) — instead an absolutely-positioned overlay with its
 * own brighter glow fades in/out on top of it via a plain opacity
 * transition, which is what actually reads as "the glow gets brighter".
 */
function useHomeCardHover() {
  const [hovered, setHovered] = useState<HomeCardKey | null>(null);

  function cardProps(key: HomeCardKey) {
    const isHovered = hovered === key;
    const isDimmed = hovered !== null && hovered !== key;
    return {
      onMouseEnter: () => setHovered(key),
      onMouseLeave: () =>
        setHovered((current: HomeCardKey | null) => (current === key ? null : current)),
      onFocus: () => setHovered(key),
      onBlur: () =>
        setHovered((current: HomeCardKey | null) => (current === key ? null : current)),
      style: {
        transform: isHovered ? 'translateY(-4px) scale(1.02)' : 'translateY(0) scale(1)',
        opacity: isDimmed ? 0.92 : 1,
      },
      className:
        'relative transition-[transform,opacity] duration-300 ease-out will-change-transform',
      overlayClassName:
        'pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-300 ease-out shadow-[0_14px_32px_-12px_rgba(0,0,0,0.35),0_0_0_1px_rgba(59,130,246,0.55),0_0_26px_4px_rgba(59,130,246,0.45),0_0_56px_14px_rgba(59,130,246,0.22)]' +
        (isHovered ? ' opacity-100' : ' opacity-0'),
    };
  }

  return cardProps;
}

type DayPart = 'morning' | 'afternoon' | 'evening';

// Uses the visitor's own device clock (local time zone), not the server's.
// 12:00am–11:59am morning, 12:00pm–4:59pm afternoon, 5:00pm–11:59pm evening.
function getDayPart(date: Date = new Date()): DayPart {
  const hour = date.getHours();
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

export default function HomePage() {
  // Set after mount: the server renders in its own time zone, so computing
  // this during render would mismatch the browser and break hydration.
  const [dayPart, setDayPart] = useState<DayPart | null>(null);
  useEffect(() => {
    setDayPart(getDayPart());
  }, []);
  const [showFaviconIntro, setShowFaviconIntro] = useState(true);
  const [showIntro, setShowIntro] = useState(true);
  const logoSrc = useLogoSrc();
  const { localize } = useAppTranslations();
  const { auth } = useDerivWSContext();
  const { authState, accounts, activeAccount, login, signUp, logout, switchAccount } = auth;
  const appName = resolveAppName();
  const greeting =
    dayPart === 'morning'
      ? localize('Good Morning, Welcome to {{appName}}', { appName })
      : dayPart === 'afternoon'
        ? localize('Good Afternoon, Welcome to {{appName}}', { appName })
        : dayPart === 'evening'
          ? localize('Good Evening, Welcome to {{appName}}', { appName })
          : localize('Welcome to {{appName}}', { appName });
  const getHomeCardProps = useHomeCardHover();
  const digitsCard = getHomeCardProps('digits');
  const robotCard = getHomeCardProps('robot');
  const minervaCard = getHomeCardProps('minerva');
  const scannerCard = getHomeCardProps('scanner');
  const evenOddCard = getHomeCardProps('evenodd');
  const backtestCard = getHomeCardProps('backtest');

  // The intro splash sits on top of the page for ~5s before fading out, but
  // these cards mount immediately underneath it. Without this gate, the
  // slide-in animation plays out (and finishes) while hidden behind the
  // splash, so nothing appears to move once it's actually visible. Instead,
  // hold each card at its from-state (opacity 0) until the splash is gone,
  // then switch to the animation so it starts the moment the user can see it.
  const panelEntranceStyle = (delayMs: number): React.CSSProperties =>
    showFaviconIntro || showIntro
      ? { opacity: 0 }
      : { animation: `home-panel-in 600ms cubic-bezier(0.16, 1, 0.3, 1) ${delayMs}ms both` };

  return (
    <>
      {showFaviconIntro && (
        <FaviconIntro onFinished={() => setShowFaviconIntro(false)} />
      )}
      {!showFaviconIntro && showIntro && (
        <IntroSplash onFinished={() => setShowIntro(false)} />
      )}
      <main className="relative flex flex-col bg-background/30 max-lg:h-dvh max-lg:overflow-y-auto lg:min-h-dvh">
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 -z-10 bg-cover bg-center"
          style={{ backgroundImage: "url('/hero-bg.jpg')" }}
        >
          <div className="absolute inset-0 bg-background/65" />
        </div>

        <Header
          authState={authState}
          accounts={accounts}
          activeAccount={activeAccount}
          onLogin={login}
          onSignUp={signUp}
          onLogout={logout}
          onSwitchAccount={switchAccount}
          logoSrc={logoSrc}
          actions={<ThemeToggle />}
        />

        {/* Spacer to push content below the fixed header */}
        <div className={authState === 'authenticated' ? 'h-[76px] shrink-0' : 'h-[66px] shrink-0'} />

        <div className="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
          <TypewriterHeading
            className={`${brandDisplay.className} text-3xl font-semibold tracking-wide text-foreground sm:text-4xl`}
            text={greeting}
            // Wait for the intro splash to finish (and the clock to be read)
            // so the typing is actually seen, not played out behind it.
            active={!showFaviconIntro && !showIntro && dayPart !== null}
          />
          <p className="mt-3 max-w-md text-sm text-muted-foreground sm:text-base">
            <Localize i18n_default_text="Trade digit contracts manually, or open the analysis view to track live ticks and place trades from one panel." />
          </p>

          <div className="mt-10 grid w-full max-w-7xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div style={panelEntranceStyle(0)}>
            <Card
              className={`panel-glow bg-card/30 backdrop-blur-md text-left ${digitsCard.className}`}
              style={digitsCard.style}
              onMouseEnter={digitsCard.onMouseEnter}
              onMouseLeave={digitsCard.onMouseLeave}
              onFocus={digitsCard.onFocus}
              onBlur={digitsCard.onBlur}
            >
              <div aria-hidden className={digitsCard.overlayClassName} />
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <LineChart className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  <Localize i18n_default_text="Digits" />
                </h2>
                <p className="text-sm text-muted-foreground">
                  <Localize i18n_default_text="Manual digit trading — pick your market, prediction and stake, and trade live." />
                </p>
                <Button
                  asChild
                  variant="outline"
                  className="mt-1 w-full hover:border-primary hover:bg-primary hover:text-primary-foreground"
                >
                  <Link href="/digits">
                    <Localize i18n_default_text="Open Digits" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            </div>

            <div style={panelEntranceStyle(130)}>
            <Card
              className={`panel-glow bg-card/30 backdrop-blur-md text-left ${robotCard.className}`}
              style={robotCard.style}
              onMouseEnter={robotCard.onMouseEnter}
              onMouseLeave={robotCard.onMouseLeave}
              onFocus={robotCard.onFocus}
              onBlur={robotCard.onBlur}
            >
              <div aria-hidden className={robotCard.overlayClassName} />
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Zap className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  <Localize i18n_default_text="Operations" />
                </h2>
                <p className="text-sm text-muted-foreground">
                  <Localize i18n_default_text="Digit frequency analysis, recent ticks and trade history alongside manual controls." />
                </p>
                <Button
                  asChild
                  variant="outline"
                  className="mt-1 w-full hover:border-primary hover:bg-primary hover:text-primary-foreground"
                >
                  <Link href="/robot">
                    <Localize i18n_default_text="Open Operations" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            </div>

            <div style={panelEntranceStyle(260)}>
            <Card
              className={`panel-glow bg-card/30 backdrop-blur-md text-left ${minervaCard.className}`}
              style={minervaCard.style}
              onMouseEnter={minervaCard.onMouseEnter}
              onMouseLeave={minervaCard.onMouseLeave}
              onFocus={minervaCard.onFocus}
              onBlur={minervaCard.onBlur}
            >
              <div aria-hidden className={minervaCard.overlayClassName} />
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Shield className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  <Localize i18n_default_text="Minerva" />
                </h2>
                <p className="text-sm text-muted-foreground">
                  <Localize i18n_default_text="Automated signal-based bot — arms on a digit streak, confirms, then trades until its take-profit or stop-loss." />
                </p>
                <Button
                  asChild
                  variant="outline"
                  className="mt-1 w-full hover:border-primary hover:bg-primary hover:text-primary-foreground"
                >
                  <Link href="/minerva">
                    <Localize i18n_default_text="Open Minerva" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            </div>

            <div style={panelEntranceStyle(390)}>
            <Card
              className={`panel-glow bg-card/30 backdrop-blur-md text-left ${scannerCard.className}`}
              style={scannerCard.style}
              onMouseEnter={scannerCard.onMouseEnter}
              onMouseLeave={scannerCard.onMouseLeave}
              onFocus={scannerCard.onFocus}
              onBlur={scannerCard.onBlur}
            >
              <div aria-hidden className={scannerCard.overlayClassName} />
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Radar className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  <Localize i18n_default_text="AI Scanner" />
                </h2>
                <p className="text-sm text-muted-foreground">
                  <Localize i18n_default_text="Scans every volatility market for the cleanest Over/Under setup, then trades it with a recovery flow." />
                </p>
                <Button
                  asChild
                  variant="outline"
                  className="mt-1 w-full hover:border-primary hover:bg-primary hover:text-primary-foreground"
                >
                  <Link href="/scanner">
                    <Localize i18n_default_text="Open AI Scanner" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            </div>

            <div style={panelEntranceStyle(520)}>
            <Card
              className={`panel-glow bg-card/30 backdrop-blur-md text-left ${evenOddCard.className}`}
              style={evenOddCard.style}
              onMouseEnter={evenOddCard.onMouseEnter}
              onMouseLeave={evenOddCard.onMouseLeave}
              onFocus={evenOddCard.onFocus}
              onBlur={evenOddCard.onBlur}
            >
              <div aria-hidden className={evenOddCard.overlayClassName} />
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Binary className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  <Localize i18n_default_text="Even/Odd" />
                </h2>
                <p className="text-sm text-muted-foreground">
                  <Localize i18n_default_text="Run-detection bot — waits for a run of odd or even digits in the same over/under half, then trades Even/Odd with the trend or against it." />
                </p>
                <Button
                  asChild
                  variant="outline"
                  className="mt-1 w-full hover:border-primary hover:bg-primary hover:text-primary-foreground"
                >
                  <Link href="/evenodd">
                    <Localize i18n_default_text="Open Even/Odd" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            </div>

            <div style={panelEntranceStyle(650)}>
            <Card
              className={`panel-glow bg-card/30 backdrop-blur-md text-left ${backtestCard.className}`}
              style={backtestCard.style}
              onMouseEnter={backtestCard.onMouseEnter}
              onMouseLeave={backtestCard.onMouseLeave}
              onFocus={backtestCard.onFocus}
              onBlur={backtestCard.onBlur}
            >
              <div aria-hidden className={backtestCard.overlayClassName} />
              <CardContent className="flex flex-col gap-3 pt-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <FlaskConical className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  <Localize i18n_default_text="Backtest" />
                </h2>
                <p className="text-sm text-muted-foreground">
                  <Localize i18n_default_text="Test a streak rule on real past ticks — win rate, profit after payout and the worst losing run — before you risk money on it." />
                </p>
                <Button
                  asChild
                  variant="outline"
                  className="mt-1 w-full hover:border-primary hover:bg-primary hover:text-primary-foreground"
                >
                  <Link href="/backtest">
                    <Localize i18n_default_text="Open Backtest" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            </div>
          </div>
        </div>

        <SupportButton />

        {/* Fixed footer */}
        <div className="fixed bottom-0 left-0 right-0 py-2 text-center bg-background/80 backdrop-blur-sm">
          <Footer />
        </div>
      </main>
    </>
  );
}
