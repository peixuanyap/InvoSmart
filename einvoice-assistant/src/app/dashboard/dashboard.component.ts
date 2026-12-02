// frontend/src/app/dashboard/dashboard.component.ts
import { Component, OnInit, computed, inject, signal, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../core/services/auth.service';
import { PermissionsService } from '../core/services/permissions.service';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { TourService } from '../core/tour/tour.service';
import {
  DashboardService, DashboardData, DashboardTotals, StatusSlice,
  TypeSlice, ClassSlice, TopClient, AttentionItem, RecentItem, DashboardPeriodType } from '../core/services/dashboard.service';
import { NgApexchartsModule } from 'ng-apexcharts';
import type {
  ApexAxisChartSeries, ApexNonAxisChartSeries, ApexChart, ApexXAxis, ApexYAxis,
  ApexStroke, ApexFill, ApexDataLabels, ApexTooltip, ApexGrid, ApexLegend,
  ApexPlotOptions, ApexMarkers, ApexStates,
} from 'ng-apexcharts';

/** Options object for the submissions area chart. */
export type AreaChartOptions = {
  series: ApexAxisChartSeries;
  chart: ApexChart;
  xaxis: ApexXAxis;
  yaxis: ApexYAxis;
  stroke: ApexStroke;
  fill: ApexFill;
  dataLabels: ApexDataLabels;
  tooltip: ApexTooltip;
  grid: ApexGrid;
  legend: ApexLegend;
  colors: string[];
  markers: ApexMarkers;
};

/** Options object for the two donut charts. */
export type DonutChartOptions = {
  series: ApexNonAxisChartSeries;
  chart: ApexChart;
  labels: string[];
  colors: string[];
  dataLabels: ApexDataLabels;
  legend: ApexLegend;
  stroke: ApexStroke;
  tooltip: ApexTooltip;
  plotOptions: ApexPlotOptions;
  states: ApexStates;
};


@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, RouterModule, NgApexchartsModule],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css'],
})
export class DashboardComponent implements OnInit {
  private readonly router = inject(Router);
  readonly auth = inject(AuthService);
  readonly perms = inject(PermissionsService);
  currentUser = computed(() => this.auth.currentUser());
  canUpload = computed(() => this.perms.canUpload());

  isDropdownOpen = signal(false);

  greeting = computed(() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  });

  // ── Remote state ──────────────────────────────────────────────
  private readonly dash = inject(DashboardService);
  private readonly lookup = inject(LhdnLookupService);

  loading = signal(true);
  loadError = signal('');
  data = signal<DashboardData | null>(null);

  // ── Period filter ──────────────────────────────────────────────
  readonly periodTypes: { key: DashboardPeriodType; label: string }[] = [
    { key: 'year', label: 'Year' },
    { key: 'month', label: 'Month' },
    { key: 'week', label: 'Week' },
  ];
  periodType = signal<DashboardPeriodType>('year');
  /** Any day inside the chosen period (YYYY-MM-DD), today by default. */
  anchor = signal(this.today());
  periodLabel = computed(() => this.data()?.period?.label ?? '');
  /** The chart's x-axis unit for its title. */
  bucketWord = computed(() => (this.periodType() === 'year' ? 'Monthly' : 'Daily'));
  /** Cannot step past the period that contains today. */
  atLatest = computed(() => {
    const p = this.data()?.period;
    return !!p?.to && p.to >= this.today();
  });

  setPeriodType(t: DashboardPeriodType) {
    if (t === this.periodType()) return;
    this.periodType.set(t);
    this.anchor.set(this.today());
    this.load();
  }

  /** Moves one year, month or week back (-1) or forward (+1). */
  stepPeriod(dir: -1 | 1) {
    const [y, m, d] = this.anchor().split('-').map(Number);
    const t = this.periodType();
    const next = t === 'year' ? new Date(Date.UTC(y + dir, 0, 1))
      : t === 'month' ? new Date(Date.UTC(y, m - 1 + dir, 1))
      : new Date(Date.UTC(y, m - 1, d + 7 * dir));
    this.anchor.set(next.toISOString().slice(0, 10));
    this.load();
  }

  private today(): string {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  }

  private readonly tour = inject(TourService);

  ngOnInit() {
    this.load();
  }

  load() {
    this.loading.set(true);
    this.loadError.set('');
    this.dash.getDashboard(this.periodType(), this.anchor()).subscribe({
      next: (d) => {
        this.data.set(d);
        this.loading.set(false);
        this.tour.offer('dashboard');      // first sign-in: show the user around
      },
      error: (e) => {
        this.loadError.set(
          e?.error?.message || 'Could not load dashboard data. Check your connection and try again.',
        );
        this.loading.set(false);
      },
    });
  }

  /** True once loaded and the chosen period has no documents. */
  isEmpty = computed(() => {
    const d = this.data();
    return !!d && d.totals.total === 0;
  });

  // ── Derived view models ────────────────────────────────────────
  // Everything below is computed from the single API response, so the template
  // never has to branch on whether data has arrived.

  private readonly EMPTY_TOTALS: DashboardTotals = {
    total: 0, submitted: 0, valid: 0, pending: 0, invalid: 0, cancelled: 0,
    drafts: 0, pendingApproval: 0, approved: 0, thisMonth: 0,
    totalValue: 0, totalTax: 0, passRate: 0,
  };

  totals = computed<DashboardTotals>(() => this.data()?.totals ?? this.EMPTY_TOTALS);

  /** The name in the greeting (the whole name: in many Malaysian names the first word is the surname). */
  firstName = computed(() => this.currentUser()?.name?.trim() || 'there');

  /**
   * The hero: how documents move from a draft to accepted by LHDN, with the
   * count at each step. Each step opens the list where it can be acted on.
   */
  journey = computed(() => {
    const t = this.totals();
    return [
      { key: 'draft',     icon: 'edit_note',     label: 'Drafts',            value: this.count(t.drafts),          hint: 'Not sent yet',            link: '/invoices' },
      { key: 'approval',  icon: 'how_to_reg',    label: 'Awaiting approval', value: this.count(t.pendingApproval), hint: 'A manager must approve',  link: '/pending-approvals' },
      { key: 'submitted', icon: 'send',          label: 'Submitted',         value: this.count(t.submitted),       hint: `${this.count(t.thisMonth)} this month`, link: '/invoices' },
      { key: 'valid',     icon: 'verified',      label: 'Valid at LHDN',     value: this.count(t.valid),           hint: 'Accepted by MyInvois',    link: '/invoices' },
    ];
  });

  /** The line under the journey: how much of what was submitted is valid. */
  journeyFoot = computed(() => {
    const t = this.totals();
    if (!t.submitted) return { pct: 0, text: 'Nothing submitted to LHDN in this period yet.' };
    const rest = Math.max(t.submitted - t.valid, 0);
    return {
      pct: Math.round((t.valid / t.submitted) * 100),
      text: `${this.count(t.valid)} of ${this.count(t.submitted)} submitted documents are valid at LHDN`
        + (rest ? `; ${this.count(rest)} are pending, invalid or cancelled.` : '.'),
    };
  });

  passRate   = computed(() => this.totals().passRate);

  /** One line under the ring that says what the pass rate means. */
  verdict = computed(() => {
    const t = this.totals(), r = this.passRate();
    if (t.submitted === 0) return { cls: 'rv-none', icon: 'hourglass_empty', text: 'Nothing submitted yet' };
    if (r >= 90) return { cls: 'rv-good', icon: 'check_circle', text: 'Excellent: almost everything passes' };
    if (r >= 75) return { cls: 'rv-warn', icon: 'error_outline', text: 'Some documents need fixing' };
    return { cls: 'rv-bad', icon: 'cancel', text: 'Many documents fail: check Needs attention' };
  });

  // ── Compliance ring (SVG): one segment per LHDN status ────────
  /** Circumference of the ring (r = 56). */
  readonly RING_C = 2 * Math.PI * 56;
  ringSegments = computed(() => {
    const slices = this.statusDonut().filter((s) => s.value > 0);
    const total = slices.reduce((a, s) => a + s.value, 0);
    if (!total) return [];
    const gap = slices.length > 1 ? 3 : 0;            // a small gap between segments
    let offset = 0;
    return slices.map((s) => {
      const full = (s.value / total) * this.RING_C;
      const seg = { label: s.label, color: s.color, len: Math.max(full - gap, 1.5), offset };
      offset += full;
      return seg;
    });
  });
  totalValue = computed(() => this.fmt(this.totals().totalValue));
  totalTax   = computed(() => this.fmt(this.totals().totalTax));
  cancelled  = computed(() => this.totals().cancelled);

  /**
   * How many of the chart's buckets have happened: in the current period the
   * line stops at today instead of dropping to 0 for days or months to come.
   */
  private elapsed = computed(() => {
    const d = this.data(), n = d?.monthly.labels.length ?? 0, p = d?.period;
    const today = this.today();
    if (!p?.from || !p?.to || today > p.to || today < p.from) return n;
    if (this.periodType() === 'year') return Math.min(Number(today.slice(5, 7)), n);
    const days = Math.round((Date.parse(today) - Date.parse(p.from)) / 86400000) + 1;
    return Math.min(Math.max(days, 1), n);
  });
  months         = computed(() => (this.data()?.monthly.labels ?? []).slice(0, this.elapsed()));
  submittedData  = computed(() => (this.data()?.monthly.submitted ?? []).slice(0, this.elapsed()));
  validData      = computed(() => (this.data()?.monthly.valid ?? []).slice(0, this.elapsed()));

  /** Donut slices, with the count pre-formatted for the legend. */
  statusDonut = computed(() => {
    const got = new Map((this.data()?.statusBreakdown ?? []).map((s: StatusSlice) => [s.label, s]));
    return this.STATUSES.map(({ label, color }) => {
      const value = got.get(label)?.value ?? 0;
      return { label, value, count: this.count(value), color };
    });
  });

  typeBreakdown = computed<TypeSlice[]>(() => this.data()?.typeBreakdown ?? []);

  /** The type bars; with no documents, the four main types at 0. */
  typeRows = computed<TypeSlice[]>(() => {
    const rows = this.typeBreakdown();
    if (rows.length) return rows;
    return [
      { code: '01', label: 'Standard Invoice', count: 0, pct: 0, color: '#6366F1' },
      { code: '02', label: 'Credit Note',      count: 0, pct: 0, color: '#EC4899' },
      { code: '03', label: 'Debit Note',       count: 0, pct: 0, color: '#F59E0B' },
      { code: '04', label: 'Refund Note',      count: 0, pct: 0, color: '#3B82F6' },
    ] as TypeSlice[];
  });

  /** Documents counted in the type breakdown. */
  typeTotal = computed(() => this.count(this.typeBreakdown().reduce((a, t) => a + t.count, 0)));

  /** The four LHDN statuses, always listed (0 when there are none), in the dashboard's colours. */
  private readonly STATUSES = [
    { label: 'Valid', color: '#16A34A' }, { label: 'Pending', color: '#D97706' },
    { label: 'Invalid', color: '#DC2626' }, { label: 'Cancelled', color: '#94A3B8' },
  ];
  /** Grey ring drawn by a donut that has nothing to show. */
  private readonly ZERO_RING = '#E5E7EB';

  /** Resolves each LHDN classification code to its human-readable description. */
  classBreakdown = computed(() =>
    (this.data()?.classBreakdown ?? []).map((c: ClassSlice) => ({
      label: this.lookup.getClassification(c.code),
      code: c.code,
      value: c.value,
      count: c.count,
      color: c.color,
    })),
  );

  topClients = computed<TopClient[]>(() => this.data()?.topClients ?? []);
  attention  = computed<AttentionItem[]>(() => this.data()?.attention ?? []);
  recent     = computed<RecentItem[]>(() => this.data()?.recent ?? []);

  // ── ApexCharts option objects ──────────────────────────────────
  // Computed rather than static: when the API response lands, the signals above
  // change and Apex re-renders. <apx-chart> owns the lifecycle, so there is no
  // canvas to destroy and no "canvas is already in use" error on re-navigation.

  private readonly tooltipTheme = {
    theme: 'light' as const,
    style: { fontSize: '12px', fontFamily: 'inherit' },
  };

  submissionChart = computed<AreaChartOptions>(() => ({
    series: [
      { name: 'Submitted', data: this.submittedData() },
      { name: 'Validated', data: this.validData() },
    ],
    chart: {
      type: 'area', height: 250, fontFamily: 'inherit',
      toolbar: { show: false }, zoom: { enabled: false },
      animations: { enabled: true, speed: 400 }, parentHeightOffset: 0,
    },
    colors: ['#7C3AED', '#16A34A'],
    stroke: { curve: 'smooth', width: [3, 2], dashArray: [0, 6] },
    fill: {
      type: ['gradient', 'solid'],
      opacity: [1, 0],
      gradient: { shadeIntensity: 1, opacityFrom: 0.22, opacityTo: 0, stops: [0, 95, 100] },
    },
    dataLabels: { enabled: false },
    markers: { size: 0, strokeWidth: 2, strokeColors: '#fff', hover: { size: 6 } },
    grid: {
      borderColor: '#EEEDF5', strokeDashArray: 4,
      xaxis: { lines: { show: false } },
      padding: { top: 0, right: 0, bottom: 0, left: 4 },
    },
    xaxis: {
      categories: this.months(),
      axisBorder: { show: false }, axisTicks: { show: false },
      labels: { style: { colors: '#9CA3AF', fontSize: '11px' } },
      tooltip: { enabled: false },
    },
    yaxis: {
      min: 0,
      forceNiceScale: true,
      labels: {
        style: { colors: '#9CA3AF', fontSize: '11px' },
        formatter: (v: number) => `${Math.round(v)}`,
      },
    },
    legend: { show: false },
    tooltip: { ...this.tooltipTheme, shared: true, intersect: false },
  }));

  classChart = computed<DonutChartOptions>(() => {
    const slices = this.classBreakdown();
    const none = slices.length === 0;
    return {
      series: none ? [1] : slices.map((c) => c.value),
      labels: none ? ['No items'] : slices.map((c) => c.label),
      colors: none ? [this.ZERO_RING] : slices.map((c) => c.color),
      chart: { type: 'donut', height: 150, fontFamily: 'inherit', animations: { speed: 400 } },
      plotOptions: { pie: { donut: { size: '68%' }, expandOnClick: false } },
      stroke: { width: none ? 0 : 2, colors: ['#fff'] },
      dataLabels: { enabled: false },
      legend: { show: false },
      states: { hover: { filter: { type: 'lighten' } } },
      tooltip: { ...this.tooltipTheme, enabled: !none, y: { formatter: (v: number) => `${v}%` } },
    };
  });

  // ── UI helpers ────────────────────────────────────────────────
  toggleDropdown() { this.isDropdownOpen.update(v => !v); }
  closeDropdown()  { this.isDropdownOpen.set(false); }

  @HostListener('document:click', ['$event'])
  clickout(event: Event) {
    const t = event.target as HTMLElement;
    if (!t.closest('.dropdown-wrapper') && !t.closest('.split-btn-container'))
      this.closeDropdown();
  }

  stCls(s: string) {
    return ({Valid:'st-valid',Pending:'st-pending',Invalid:'st-invalid',Rejected:'st-rejected',Cancelled:'st-cancelled'} as any)[s] ?? 'st-pending';
  }
  /** LHDN document type code → name, for the code chip's hover text. */
  typeName(code: string) {
    return ({ '01': 'Invoice', '02': 'Credit note', '03': 'Debit note', '04': 'Refund note',
              '11': 'Self-billed invoice', '12': 'Self-billed credit note', '13': 'Self-billed debit note',
              '14': 'Self-billed refund note' } as Record<string, string>)[code] ?? 'Invoice';
  }
  attnCls(s: string) {
    return ({Invalid:'at-invalid',Pending:'at-pending',Rejected:'at-rejected'} as any)[s] ?? 'at-pending';
  }
  fmt(n: number) { return `RM ${Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
  /** Thousands-separated integer, e.g. 1,234. */
  count(n: number) { return Number(n || 0).toLocaleString('en-MY'); }
  /** Renders an ISO timestamp as a short local date. */
  day(d: string) { return d ? new Date(d).toLocaleDateString('en-MY', { year: 'numeric', month: 'short', day: '2-digit' }) : '—'; }
  nav(p: string) { this.router.navigate([p]); }
}