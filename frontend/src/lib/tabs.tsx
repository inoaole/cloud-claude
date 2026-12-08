import type { ComponentType, SVGProps } from 'react';
import { IconChart, IconCheck, IconChat, IconMe, IconTerm } from '../components/icons';

export interface TabDef {
  path: string;
  label: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
}

/** The five tabs, in tab-bar order (DESIGN.md Companion: 대화 · 코드 · 주식 · 판정 · 나). */
export const TABS: TabDef[] = [
  { path: '/', label: '대화', Icon: IconChat },
  { path: '/code', label: '코드', Icon: IconTerm },
  { path: '/stocks', label: '주식', Icon: IconChart },
  { path: '/verdicts', label: '판정', Icon: IconCheck },
  { path: '/me', label: '나', Icon: IconMe },
];
