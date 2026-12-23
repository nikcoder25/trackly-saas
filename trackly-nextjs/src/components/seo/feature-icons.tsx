import {
  Activity, ArrowLeftRight, ArrowRight, Bell, Blocks, BookOpen, Bot, Brain, Building2, Calculator, CaseSensitive,
  ChartColumn, ChartPie, CircleDot, CircleHelp, Clock, Command, Compass, Crosshair, Diamond, Download, FileText,
  Files, Flag, FolderOpen, Gift, Globe, Hash, HeartPulse, Hexagon, Hourglass, House, KeyRound, LayoutGrid, Link,
  Lock, LockKeyhole, Mail, MapPin, MessageSquare, Microscope, NotebookPen, NotepadText, Package, PenLine, Pencil,
  Plane, Play, RefreshCw, RotateCcw, Scale, Search, Settings, Shield, Sparkles, Star, Swords, Tag, Target,
  Ticket, Timer, TrendingDown, TrendingUp, TriangleAlert, Webhook, Wrench, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/* Line icons for the shared feature cards, drawn the same way as the /tools
   hub (lucide, 1.8 stroke).

   Pages used to pass a text glyph or an emoji as a card's `icon`. Those
   render in whatever font the visitor's system has, so they looked odd and
   differed between devices. FeatureGrid now draws a line icon instead: a page
   either passes a lucide icon for the card, or keeps its old glyph and gets
   the stand-in from this table. A string that is not in the table (a circled
   step number, a short label) is drawn as text, as before. */
const GLYPH_ICONS: Record<string, LucideIcon> = {
  '◎': Target, '◉': CircleDot, '⌖': Crosshair,
  '◐': ChartPie, '◑': ChartPie, '◒': ChartPie, '◓': ChartPie, '◔': ChartPie, '◕': ChartPie,
  '⟁': Link, '🔗': Link,
  '⚙': Settings, '⚙️': Settings,
  '⚠': TriangleAlert,
  '$': Tag, '🏷': Tag,
  '#': Hash,
  '✺': Sparkles, '✦': Sparkles,
  '⌁': Activity,
  '⬢': Hexagon, '⌬': Hexagon,
  '◈': Diamond, '◊': Diamond, '◆': Diamond,
  '⭑': Star,
  '⇋': ArrowLeftRight, '⟶': ArrowRight,
  '⌘': Command,
  '⬚': FileText, '📄': FileText, '📑': Files, '🗒': NotepadText, '📝': NotebookPen,
  '⛶': LayoutGrid,
  '◷': Clock, '⏱': Timer, '⌛': Hourglass,
  '↘': TrendingDown, '📈': TrendingUp, '📊': ChartColumn,
  '⚕': HeartPulse, '⚖': Scale, '⌂': House, '✈': Plane,
  '↻': RefreshCw, '↺': RotateCcw,
  '✉': Mail, '⇩': Download,
  '✎': Pencil, '✍️': PenLine,
  '⚔': Swords,
  '🪝': Webhook, '🔧': Wrench, '🛠': Wrench, '🧰': Wrench,
  '⚡': Zap,
  '🗂': FolderOpen, '🎫': Ticket, '💬': MessageSquare,
  '🌐': Globe, '🤖': Bot,
  '🔑': KeyRound, '🔐': LockKeyhole, '🔒': Lock, '🛡': Shield,
  '📦': Package, '🧱': Blocks,
  '🏁': Flag, '❓': CircleHelp, '▶️': Play, '📍': MapPin, '🔔': Bell, '🧭': Compass,
  '🏢': Building2, '🔎': Search, '🧮': Calculator, '🆓': Gift, '🔤': CaseSensitive,
  '🧠': Brain, '📚': BookOpen, '🔬': Microscope,
};

export function lineIcon(Icon: LucideIcon, size = 20) {
  return <Icon aria-hidden="true" size={size} strokeWidth={1.8} />;
}

/** The line icon for a card's `icon` value, or the value itself when it is
 *  already an element or has no stand-in. */
export function resolveFeatureIcon(icon: React.ReactNode): React.ReactNode {
  if (typeof icon !== 'string') return icon;
  const Icon = GLYPH_ICONS[icon];
  return Icon ? lineIcon(Icon) : icon;
}
