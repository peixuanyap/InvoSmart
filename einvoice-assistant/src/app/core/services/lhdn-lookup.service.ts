import { Injectable, signal } from '@angular/core';

export interface LhdnCode {
    Code: string;
    Description: string;
}

export interface MsicCode extends LhdnCode {
    'MSIC Category Reference': string;
}

interface RawCountry { Code: string; Country: string; }
interface RawCurrency { Code: string; Currency: string; }
interface RawPaymentMode { Code: string; 'Payment Method': string; }
interface RawState { Code: string; State: string; }
interface RawUom { Code: string; 'Name': string; }

import TAX_TYPES_RAW from '../lhdn/tax-types.json';
import CLASSIFICATION_RAW from '../lhdn/classification-codes.json';
import COUNTRY_CODES_RAW from '../lhdn/country-codes.json';
import CURRENCY_CODES_RAW from '../lhdn/currency-codes.json';
import INVOICE_TYPES_RAW from '../lhdn/invoice-types.json';
import MSIC_CODES_RAW from '../lhdn/msic-codes.json';
import PAYMENT_MODES_RAW from '../lhdn/payment-modes.json';
import STATE_CODES_RAW from '../lhdn/state-codes.json';
import UOM_CODES_RAW from '../lhdn/uom-codes.json';

function norm(raw: { Code: string; Description: string }[]): LhdnCode[] {
    return raw.map(r => ({ Code: r.Code, Description: r.Description }));
}
 
function normCountry(raw: RawCountry[]): LhdnCode[] {
    return raw.map(r => ({ Code: r.Code, Description: r.Country }));
}
 
function normCurrency(raw: RawCurrency[]): LhdnCode[] {
    return raw.map(r => ({ Code: r.Code, Description: r.Currency }));
}

function normPaymentMode(raw: RawPaymentMode[]): LhdnCode[] {
    return raw.map(r => ({ Code: r.Code, Description: r['Payment Method'] }));
}
 
function normState(raw: RawState[]): LhdnCode[] {
    return raw.map(r => ({ Code: r.Code, Description: r.State }));
}
 
function normUom(raw: RawUom[]): LhdnCode[] {
    return raw.map(r => ({ Code: r.Code, Description: r['Name'] }));
}

function normMsic(raw: any[]): MsicCode[] {
    return raw.map(r => ({
        Code: r.Code,
        Description: r.Description,
        'MSIC Category Reference': r['MSIC Category Reference'] ?? '',
    }));
}

@Injectable({ providedIn: 'root' })
export class LhdnLookupService {
    readonly taxTypes: LhdnCode[] = norm(TAX_TYPES_RAW as any);
    readonly classificationCodes: LhdnCode[] = norm(CLASSIFICATION_RAW as any);
    readonly countryCodes: LhdnCode[] = normCountry(COUNTRY_CODES_RAW as any);
    readonly currencyCodes: LhdnCode[] = normCurrency(CURRENCY_CODES_RAW as any);
    readonly invoiceTypes: LhdnCode[] = norm(INVOICE_TYPES_RAW as any);
    readonly msicCodes: MsicCode[] = normMsic(MSIC_CODES_RAW as any);
    readonly paymentModes: LhdnCode[] = normPaymentMode(PAYMENT_MODES_RAW as any);
    readonly stateCodes: LhdnCode[] = normState(STATE_CODES_RAW as any);
    readonly uomCodes: LhdnCode[] = normUom(UOM_CODES_RAW as any);

    readonly msicByCategory: Record<string, MsicCode[]> = (() => {
        const groups: Record<string, MsicCode[]> = {};
        for (const item of this.msicCodes) {
            const cat = item['MSIC Category Reference'] || 'Other';
            if (!groups[cat]) groups[cat] = [];
            groups[cat].push(item);
        }
        return groups;
    })();

    readonly msicCategories: string[] = Object.keys(this.msicByCategory).sort();

    private makeMap(list: LhdnCode[]): Map<string, string> {
        return new Map(list.map(item => [item.Code, item.Description]));
    }

    private taxTypeMap = this.makeMap(this.taxTypes);
    private classificationMap = this.makeMap(this.classificationCodes);
    private countryMap = this.makeMap(this.countryCodes);
    private currencyMap = this.makeMap(this.currencyCodes);
    private invoiceTypeMap = this.makeMap(this.invoiceTypes);
    private msicMap = this.makeMap(this.msicCodes);
    private paymentModeMap = this.makeMap(this.paymentModes);
    private stateMap = this.makeMap(this.stateCodes);
    private uomMap = this.makeMap(this.uomCodes);

    getTaxType(code: string): string { return this.taxTypeMap.get(code) ?? code; }
    getClassification(code: string): string { return this.classificationMap.get(code) ?? code; }
    getCountry(code: string): string { return this.countryMap.get(code) ?? code; }
    getCurrency(code: string): string { return this.currencyMap.get(code) ?? code; }
    getInvoiceType(code: string): string { return this.invoiceTypeMap.get(code) ?? code; }
    getMsic(code: string): string { return this.msicMap.get(code) ?? code; }
    getPaymentMode(code: string): string { return this.paymentModeMap.get(code) ?? code; }
    getState(code: string): string { return this.stateMap.get(code) ?? code; }
    getUom(code: string): string { return this.uomMap.get(code) ?? code; }

    getMsicEntry(code: string): MsicCode | undefined {
        return this.msicCodes.find(m => m.Code === code);
    }

    getMsicLabel(code: string): string {
        const entry = this.getMsicEntry(code);
        if (!entry) return code;
        const cat = entry['MSIC Category Reference'];
        return `${entry.Code} — ${entry.Description}${cat ? ` (${cat})` : ''}`;
    }
    
    getLabel(list: LhdnCode[], code: string): string {
        return list.find(item => item.Code === code)?.Description ?? code;
    }

    searchMsic(query: string): MsicCode[] {
        if (!query)
            return this.msicCodes;

        const q = query.toLowerCase();
        return this.msicCodes.filter(c =>
            c.Code.toLowerCase().includes(q) ||
            c.Description.toLowerCase().includes(q) ||
            c['MSIC Category Reference'].toLowerCase().includes(q)
        );
    }

    searchCountry(query: string): LhdnCode[] {
        if (!query) 
            return this.countryCodes;

        const q = query.toLowerCase();
        return this.countryCodes.filter(c =>
            c.Code.toLowerCase().includes(q) ||
            c.Description.toLowerCase().includes(q)
        );
    }
}