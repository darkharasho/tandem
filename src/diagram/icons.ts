import type { IconName } from '../../shared/diagram';
import {
  Bell, Bot, Box, Brain, Calendar, ChartColumn, Check, Clock, Cloud, Code, Cpu, CreditCard, Database, Download, Eye,
  File, Filter, Flag, Folder, GitBranch, Globe, Heart, House, Image, Inbox, KeyRound, Layers, Link, Lock, Mail,
  MessageSquare, Monitor, Package, Phone, Play, RefreshCw, Rocket, Search, Send, Server, Settings, Shield,
  ShoppingCart, Smartphone, Sparkles, Star, Terminal, TriangleAlert, Upload, User, Users, Webhook, Wifi, Workflow, X, Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * Icons a diagram node can name with `"icon": "<name>"`. A curated set keeps the
 * bundle small and gives the AI a short, predictable vocabulary; to extend it,
 * add the name to ICON_NAMES in shared/diagram.ts and map it here.
 */
export const DIAGRAM_ICONS: Record<IconName, LucideIcon> = {
  alert: TriangleAlert, bell: Bell, bot: Bot, box: Box, brain: Brain, calendar: Calendar, chart: ChartColumn,
  check: Check, clock: Clock, cloud: Cloud, code: Code, cpu: Cpu, card: CreditCard, database: Database,
  download: Download, eye: Eye, file: File, filter: Filter, flag: Flag, folder: Folder, branch: GitBranch,
  globe: Globe, heart: Heart, home: House, image: Image, inbox: Inbox, key: KeyRound, layers: Layers, link: Link,
  lock: Lock, mail: Mail, message: MessageSquare, monitor: Monitor, package: Package, phone: Phone, play: Play,
  refresh: RefreshCw, rocket: Rocket, search: Search, send: Send, server: Server, settings: Settings,
  shield: Shield, cart: ShoppingCart, mobile: Smartphone, sparkles: Sparkles, star: Star, terminal: Terminal,
  upload: Upload, user: User, users: Users, webhook: Webhook, wifi: Wifi, workflow: Workflow, x: X, zap: Zap,
};
