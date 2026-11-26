// frontend/src/app/dashboard/dashboard.component.ts
import { Component, OnInit, computed, inject, signal, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../core/services/auth.service';
import { PermissionsService } from '../core/services/permissions.service';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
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

  stats = computed(() => {
    const t = this.totals();
    return [
      { label: 'Total Submitted',   value: this.count(t.submitted), sub: `${t.thisMonth} this month`, icon: 'send',         bg: '#EEF2FF', clr: '#6366F1' },
      { label: 'Valid',             value: this.count(t.valid),     sub: 'LHDN accepted',             icon: 'check_circle', bg: '#DCFCE7', clr: '#16A34A' },
      { label: 'Pending',           value: this.count(t.pending),   sub: 'Awaiting LHDN',             icon: 'schedule',     bg: '#FEF9C3', clr: '#CA8A04' },
      { label: 'Rejected/Invalid',  value: this.count(t.invalid),   sub: 'Need attention',            icon: 'cancel',       bg: '#FEE2E2', clr: '#DC2626' },
    ];
  });

  passRate   = computed(() => this.totals().passRate);
  totalValue = computed(() => this.fmt(this.totals().totalValue));
  totalTax   = computed(() => this.fmt(this.totals().totalTax));
  cancelled  = computed(() => this.totals().cancelled);

  months         = computed(() => this.data()?.monthly.labels ?? []);
  submittedData  = computed(() => this.data()?.monthly.submitted ?? []);
  validData      = computed(() => this.data()?.monthly.valid ?? []);

  /** Donut slices, with the count pre-formatted for the legend. */
  statusDonut = computed(() => {
    const got = new Map((this.data()?.statusBreakdown ?? []).map((s: StatusSlice) => [s.label, s]));
    return this.STATUSES.map(({ label, color }) => {
      const value = got.get(label)?.value ?? 0;
      return { label, value, count: this.count(value), color: got.get(label)?.color ?? color };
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

  /** The four LHDN statuses, always listed (0 when there are none). */
  private readonly STATUSES = [
    { label: 'Valid', color: '#22C55E' }, { label: 'Pending', color: '#EAB308' },
    { label: 'Invalid', color: '#EF4444' }, { label: 'Cancelled', color: '#9CA3AF' },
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

  /** Total shown in the middle of the status donut. */
  statusTotal = computed(() =>
    this.count(this.statusDonut().reduce((s, x) => s + x.value, 0)),
  );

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
      type: 'area', height: 140, fontFamily: 'inherit',
      toolbar: { show: false }, zoom: { enabled: false },
      animations: { enabled: true, speed: 400 }, parentHeightOffset: 0,
    },
    colors: ['#6366F1', '#22C55E'],
    stroke: { curve: 'smooth', width: [2.5, 2], dashArray: [0, 5] },
    fill: {
      type: 'gradient',
      gradient: { shadeIntensity: 1, opacityFrom: 0.28, opacityTo: 0.02, stops: [0, 90, 100] },
    },
    dataLabels: { enabled: false },
    markers: { size: 0, hover: { size: 5 } },
    grid: {
      borderColor: '#F3F4F6', strokeDashArray: 0,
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
      labels: {
        style: { colors: '#9CA3AF', fontSize: '11px' },
        formatter: (v: number) => `${Math.round(v)}`,
      },
    },
    legend: { show: false },
    tooltip: { ...this.tooltipTheme, shared: true, intersect: false },
  }));

  statusChart = computed<DonutChartOptions>(() => {
    const slices = this.statusDonut().filter((s) => s.value > 0);
    const none = slices.length === 0;              // nothing yet: one grey ring, no tooltip
    return {
      series: none ? [1] : slices.map((s) => s.value),
      labels: none ? ['No documents'] : slices.map((s) => s.label),
      colors: none ? [this.ZERO_RING] : slices.map((s) => s.color),
      chart: { type: 'donut', height: 160, fontFamily: 'inherit', animations: { speed: 400 } },
      plotOptions: { pie: { donut: { size: '62%' }, expandOnClick: false } },
      stroke: { width: none ? 0 : 2, colors: ['#fff'] },
      dataLabels: { enabled: false },
      legend: { show: false },
      states: { hover: { filter: { type: 'lighten' } } },
      tooltip: { ...this.tooltipTheme, enabled: !none, y: { formatter: (v: number) => `${v} invoices` } },
    };
  });

  classChart = computed<DonutChartOptions>(() => {
    const slices = this.classBreakdown();
    const none = slices.length === 0;
    return {
      series: none ? [1] : slices.map((c) => c.value),
      labels: none ? ['No items'] : slices.map((c) => c.label),
      colors: none ? [this.ZERO_RING] : slices.map((c) => c.color),
      chart: { type: 'donut', height: 130, fontFamily: 'inherit', animations: { speed: 400 } },
      plotOptions: { pie: { donut: { size: '55%' }, expandOnClick: false } },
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