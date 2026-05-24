// frontend/src/app/dashboard/dashboard.component.ts
import { Component, computed, inject, signal, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../core/services/auth.service';
import { PermissionsService } from '../core/services/permissions.service';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css'],
})
export class DashboardComponent {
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

  // ── 4 primary stat cards ─────────────────────────────────────
  // These come from your invoices table — all derivable without payment data
  readonly stats = [
    {
      label: 'Total Submitted',
      value: '1,234',
      sub: 'This month',
      icon: 'send',
      bg: '#EEF2FF',
      clr: '#6366F1',
    },
    {
      label:  'Valid',
      value: '1,089',
      sub: 'LHDN accepted',
      icon: 'check_circle',
      bg: '#DCFCE7',
      clr: '#16A34A',
    },
    {
      label: 'Pending',
      value: '98',
      sub: 'Awaiting LHDN',
      icon: 'schedule',
      bg: '#FEF9C3',
      clr: '#CA8A04',
    },
    {
      label: 'Rejected / Invalid',
      value: '47',
      sub: 'Need attention',
      icon: 'cancel',
      bg: '#FEE2E2',
      clr: '#DC2626',
    },
  ];

  // ── Pass rate + volume KPIs ───────────────────────────────────
  readonly passRate = 88.2;   // Valid / Total * 100
  readonly totalValue = 'RM 2,841,500';  // sum(total_amount) — invoice face value
  readonly totalTax = 'RM 170,490';    // sum(tax_amount)
  readonly cancelled = 47;

  // ── Submissions by month (count of invoices submitted) ────────
  readonly months = ['J','F','M','A','M','J','J','A','S','O','N','D'];
  readonly submittedData = [80, 105, 92, 134, 118, 156, 142, 178, 163, 190, 175, 210];
  readonly validData = [70,  90, 80, 118, 102, 140, 128, 160, 145, 168, 155, 186];

  // ── LHDN status breakdown (donut) ────────────────────────────
  readonly statusDonut = [
    { label: 'Valid', pct: 88, count: '1,089', color: '#22C55E' },
    { label: 'Pending', pct:  8, count: '98', color: '#EAB308' },
    { label: 'Rejected', pct:  3, count: '37', color: '#EF4444' },
    { label: 'Cancelled', pct:  1, count: '10', color: '#9CA3AF' },
  ];

  // ── Invoice type breakdown (LHDN type codes) ──────────────────
  readonly typeBreakdown = [
    { code: '01', label: 'Standard Invoice', count: 980, pct: 79, color: '#6366F1' },
    { code: '02', label: 'Credit Note', count: 124, pct: 10, color: '#EC4899' },
    { code: '03', label: 'Debit Note', count: 74, pct: 6, color: '#F59E0B' },
    { code: '04', label: 'Refund Note', count: 31, pct: 3, color: '#3B82F6' },
    { code: '11', label: 'Self-Billed', count: 25, pct: 2, color: '#A855F7' },
  ];

  // ── Classification code breakdown (from line items) ───────────
  readonly classBreakdown = [
    { code: '001', label: 'Professional Services', pct: 28, color: '#6366F1' },
    { code: '002', label: 'Goods & Materials', pct: 22, color: '#A855F7' },
    { code: '003', label: 'Technology & Software', pct: 18, color: '#EC4899' },
    { code: '004', label: 'Marketing & Advertising', pct: 12, color: '#F59E0B' },
    { code: '005', label: 'Office Supplies', pct: 9, color: '#22C55E' },
    { code: '006', label: 'Travel & Entertainment', pct: 7, color: '#3B82F6' },
    { code: '007', label: 'Others', pct: 4, color: '#F97316' },
  ];

  // ── Top clients by invoices sent ──────────────────────────────
  readonly topClients = [
    { name: 'Enterprise LLC', init: 'E', clr: '#22C55E', count: 20, pct: 100 },
    { name: 'Global Inc', init: 'G', clr: '#EC4899', count: 15, pct:  75 },
    { name: 'Acme Corp', init: 'A', clr: '#6366F1', count: 12, pct:  60 },
    { name: 'Tech Solutions Sdn Bhd',  init: 'T', clr: '#8B5CF6', count:  8, pct:  40 },
    { name: 'StartupXYZ', init: 'S', clr: '#F59E0B', count:  5, pct:  25 },
  ];

  // ── Invoices needing attention (Invalid / Pending) ────────────
  readonly attention = [
    { id: 'INV-089', client: 'Acme Corp', status: 'Invalid', reason: 'TIN mismatch',      date: '2026-04-20' },
    { id: 'INV-091', client: 'Global Inc', status: 'Invalid', reason: 'Missing MSIC code',  date: '2026-04-19' },
    { id: 'INV-094', client: 'StartupXYZ', status: 'Pending', reason: 'Awaiting validation', date: '2026-04-19' },
    { id: 'CN-012', client: 'Acme Corp', status: 'Rejected', reason: 'Invalid ref invoice', date: '2026-04-18' },
  ];

  // ── Recent invoices ───────────────────────────────────────────
  readonly recent = [
    { id:'INV-001', client:'Acme Corp', init:'A', clr:'#6366F1', amount:2450,  date:'2026-04-20', status:'Valid'   },
    { id:'INV-002', client:'Tech Solutions Sdn Bhd',init:'T', clr:'#8B5CF6', amount:1890,  date:'2026-04-19', status:'Pending' },
    { id:'INV-003', client:'Global Inc', init:'G', clr:'#EC4899', amount:3200,  date:'2026-04-18', status:'Valid'   },
    { id:'INV-004', client:'StartupXYZ', init:'S', clr:'#F59E0B', amount:1250,  date:'2026-04-15', status:'Invalid' },
    { id:'INV-005', client:'Enterprise LLC', init:'E', clr:'#22C55E', amount:5600,  date:'2026-04-14', status:'Valid'   },
  ];

  toggleDropdown() {
    this.isDropdownOpen.update(v => !v);
  }

  closeDropdown() {
    this.isDropdownOpen.set(false);
  }

  // Automatically dismiss menu if user clicks anywhere else on the screen
  @HostListener('document:click', ['$event'])
  clickout(event: Event) {
    const target = event.target as HTMLElement;
    if (!target.closest('.dropdown-wrapper') && !target.closest('.split-btn-container')) {
      this.closeDropdown();
    }
  }

  // ── SVG helpers ───────────────────────────────────────────────
  donutPaths(segs: {pct:number,color:string}[], cx=100,cy=100,r=70,ri=44): string {
    let angle = -90, out = '';
    for (const s of segs) {
      const sw = s.pct/100*360, a1 = angle*Math.PI/180, a2 = (angle+sw)*Math.PI/180, lg = sw>180?1:0;
      out += `<path d="M${cx+r*Math.cos(a1)},${cy+r*Math.sin(a1)}A${r},${r} 0 ${lg},1 ${cx+r*Math.cos(a2)},${cy+r*Math.sin(a2)}L${cx+ri*Math.cos(a2)},${cy+ri*Math.sin(a2)}A${ri},${ri} 0 ${lg},0 ${cx+ri*Math.cos(a1)},${cy+ri*Math.sin(a1)}Z" fill="${s.color}"/>`;
      angle += sw;
    }
    return out;
  }

  line(d:number[],W=420,H=130):string {
    const mx=Math.max(...d),mn=Math.min(...d),rng=mx-mn||1;
    return `M${d.map((v,i)=>`${i/(d.length-1)*W},${H-((v-mn)/rng)*(H-20)-10}`).join('L')}`;
  }
  fill(d:number[],W=420,H=130):string {
    const mx=Math.max(...d),mn=Math.min(...d),rng=mx-mn||1;
    return `M0,${H}L${d.map((v,i)=>`${i/(d.length-1)*W},${H-((v-mn)/rng)*(H-20)-10}`).join('L')}L${W},${H}Z`;
  }

  stCls(s:string){
    return {Valid:'st-valid',Pending:'st-pending',Invalid:'st-invalid',Rejected:'st-rejected',Cancelled:'st-cancelled'}[s]??'st-pending';
  }
  attnCls(s:string){
    return {Invalid:'at-invalid',Pending:'at-pending',Rejected:'at-rejected'}[s]??'at-pending';
  }

  fmt(n:number){return`RM ${n.toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2})}`;}
  nav(p:string){this.router.navigate([p]);}
}