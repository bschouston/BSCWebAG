"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth-context";
import {
  Calendar,
  LayoutDashboard,
  Settings,
  ClipboardList,
  Newspaper,
  Images,
  Trophy,
  TabletSmartphone,
  FileText,
  ChevronDown,
  Archive,
  List,
  Users,
  Dumbbell,
  ShoppingBag,
} from "lucide-react";

const flatItems: Array<{
  href: string;
  icon: typeof LayoutDashboard;
  label: string;
  exact?: boolean;
}> = [
  { href: "/admin", icon: LayoutDashboard, label: "Overview", exact: true },
  { href: "/admin/members", icon: Users, label: "Members" },
  { href: "/admin/events", icon: Calendar, label: "Manage Events" },
  { href: "/admin/sports", icon: Dumbbell, label: "Manage Sports" },
  { href: "/admin/news", icon: Newspaper, label: "Manage News" },
  { href: "/admin/homepage", icon: Images, label: "Manage Homepage" },
  { href: "/admin/shop", icon: ShoppingBag, label: "Manage Shop" },
  { href: "/admin/rsvps", icon: ClipboardList, label: "Manage Registrations" },
  { href: "/admin/registration-forms", icon: FileText, label: "Registration Forms" },
  { href: "/admin/settings", icon: Settings, label: "Settings" },
];

type TournamentNav = {
  id: string;
  name: string;
  status: string;
};

function isActive(pathname: string, href: string, exact?: boolean) {
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavButton({
  href,
  label,
  icon: Icon,
  active,
  size = "default",
  className,
}: {
  href: string;
  label: string;
  icon?: typeof Trophy;
  active: boolean;
  size?: "default" | "sm";
  className?: string;
}) {
  return (
    <Link href={href}>
      <Button
        variant={active ? "secondary" : "ghost"}
        size={size}
        className={cn(
          "w-full justify-start",
          size === "sm" && "font-normal",
          active && "bg-sidebar-accent text-sidebar-accent-foreground",
          className
        )}
      >
        {Icon ? <Icon className={cn("mr-2", size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4")} /> : null}
        <span className="truncate">{label}</span>
      </Button>
    </Link>
  );
}

const TOURNAMENTS_SECTION_KEY = "bsc.admin-sidebar.tournaments-open";

function loadTournamentsSectionOpen(userId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = localStorage.getItem(`${TOURNAMENTS_SECTION_KEY}.${userId}`);
    if (raw === null) return false;
    return raw === "1";
  } catch {
    return false;
  }
}

function saveTournamentsSectionOpen(userId: string, open: boolean) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(`${TOURNAMENTS_SECTION_KEY}.${userId}`, open ? "1" : "0");
  } catch {
    // ignore quota / private mode
  }
}

export function AdminSidebar() {
  const pathname = usePathname();
  const { user } = useAuth();
  const [tournaments, setTournaments] = useState<TournamentNav[]>([]);
  const [sectionOpen, setSectionOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [sectionPrefReady, setSectionPrefReady] = useState(false);

  const activeTournaments = useMemo(
    () => tournaments.filter((t) => ["ACTIVE", "DRAFT", "COMPLETED"].includes(t.status)),
    [tournaments]
  );
  const archivedTournaments = useMemo(
    () => tournaments.filter((t) => t.status === "ARCHIVED"),
    [tournaments]
  );

  const pathTournamentId = useMemo(() => {
    const m = pathname.match(/^\/admin\/tournaments\/([^/]+)/);
    if (!m) return null;
    if (m[1] === "new") return null;
    return m[1];
  }, [pathname]);

  const tournamentsSectionActive =
    pathname.startsWith("/admin/tournaments") ||
    pathname.startsWith("/admin/trackers") ||
    pathname.startsWith("/admin/tracker-logs") ||
    pathname.startsWith("/admin/fantasy");

  useEffect(() => {
    if (!user?.uid) return;
    setSectionOpen(loadTournamentsSectionOpen(user.uid));
    setSectionPrefReady(true);
  }, [user?.uid]);

  useEffect(() => {
    if (!sectionPrefReady) return;
    if (tournamentsSectionActive) setSectionOpen(true);
  }, [tournamentsSectionActive, sectionPrefReady]);

  const toggleTournamentsSection = () => {
    setSectionOpen((prev) => {
      const next = !prev;
      if (user?.uid) saveTournamentsSectionOpen(user.uid, next);
      return next;
    });
  };

  useEffect(() => {
    if (pathTournamentId && archivedTournaments.some((t) => t.id === pathTournamentId)) {
      setArchiveOpen(true);
    }
  }, [pathTournamentId, archivedTournaments]);

  useEffect(() => {
    if (!user) return;
    let mounted = true;
    const load = async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/tournaments", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!mounted || !res.ok) return;
        setTournaments(
          ((data.tournaments ?? []) as TournamentNav[]).map((t) => ({
            id: t.id,
            name: t.name,
            status: t.status,
          }))
        );
      } catch {
        // ignore
      }
    };
    void load();
    const onChanged = () => void load();
    window.addEventListener("bsc:tournaments-changed", onChanged);
    return () => {
      mounted = false;
      window.removeEventListener("bsc:tournaments-changed", onChanged);
    };
  }, [user]);

  const renderTournamentLink = (t: TournamentNav) => {
    const base = `/admin/tournaments/${t.id}`;
    return (
      <NavButton
        key={t.id}
        href={`${base}/players`}
        label={t.status === "DRAFT" ? `${t.name} (Draft)` : t.status === "COMPLETED" ? `${t.name} (Completed)` : t.name}
        icon={Trophy}
        active={isActive(pathname, base)}
        size="sm"
      />
    );
  };

  return (
    <div className="w-64 border-r bg-sidebar h-full flex flex-col overflow-y-auto">
      <div className="p-6">
        <h2 className="text-lg font-bold tracking-tight text-destructive">Admin Zone</h2>
      </div>
      <nav className="flex-1 px-4 space-y-1 pb-6">
        {flatItems.slice(0, 6).map((item) => (
          <NavButton
            key={item.href}
            href={item.href}
            label={item.label}
            icon={item.icon}
            active={isActive(pathname, item.href, item.exact)}
          />
        ))}

        <div className="pt-1">
          <Button
            type="button"
            variant={tournamentsSectionActive ? "secondary" : "ghost"}
            className={cn(
              "w-full justify-start",
              tournamentsSectionActive && "bg-sidebar-accent/60 text-sidebar-accent-foreground"
            )}
            onClick={toggleTournamentsSection}
          >
            <Trophy className="mr-2 h-4 w-4" />
            <span className="flex-1 text-left">Tournaments</span>
            <ChevronDown
              className={cn("h-4 w-4 opacity-70 transition-transform", sectionOpen && "rotate-180")}
            />
          </Button>

          {sectionOpen ? (
            <div className="mt-1 ml-2 pl-2 border-l space-y-1">
              <NavButton
                href="/admin/tournaments"
                label="All tournaments"
                icon={List}
                active={pathname === "/admin/tournaments" || pathname === "/admin/tournaments/new"}
                size="sm"
              />

              {activeTournaments.length === 0 ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">No active tournaments</p>
              ) : (
                activeTournaments.map(renderTournamentLink)
              )}

              <NavButton
                href="/admin/trackers"
                label="Tracker Logins"
                icon={TabletSmartphone}
                active={isActive(pathname, "/admin/trackers")}
                size="sm"
              />

              <NavButton
                href="/admin/fantasy"
                label="Fantasy Logins"
                icon={Trophy}
                active={isActive(pathname, "/admin/fantasy")}
                size="sm"
              />

              <div className="pt-1">
                <Button
                  type="button"
                  variant={archiveOpen || archivedTournaments.some((t) => t.id === pathTournamentId) ? "secondary" : "ghost"}
                  size="sm"
                  className="w-full justify-start font-normal"
                  onClick={() => setArchiveOpen((v) => !v)}
                >
                  <Archive className="mr-2 h-3.5 w-3.5" />
                  <span className="flex-1 text-left">Tournaments Archive</span>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 opacity-70 transition-transform",
                      archiveOpen && "rotate-180"
                    )}
                  />
                </Button>
                {archiveOpen ? (
                  <div className="mt-1 ml-3 pl-2 border-l space-y-0.5">
                    {archivedTournaments.length === 0 ? (
                      <p className="px-2 py-1 text-xs text-muted-foreground">No archived tournaments</p>
                    ) : (
                      archivedTournaments.map(renderTournamentLink)
                    )}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {flatItems.slice(6).map((item) => (
          <NavButton
            key={item.href}
            href={item.href}
            label={item.label}
            icon={item.icon}
            active={isActive(pathname, item.href)}
          />
        ))}
      </nav>
    </div>
  );
}
