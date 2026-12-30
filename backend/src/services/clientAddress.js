import { checkPostcode, POSTCODE_REQUIRED } from './postcodes.js';

// Mirrors the LHDN country dropdown in core/lhdn/country-codes.json.
const countries = new Set('ABW AFG AGO AIA ALA ALB AND ANT ARE ARG ARM ASM ATA ATF ATG AUS AUT AZE BDI BEL BEN BES BFA BGD BGR BHR BHS BIH BLM BLR BLZ BMU BOL BRA BRB BRN BTN BVT BWA CAF CAN CCK CHE CHL CHN CIV CMR COD COG COK COL COM CPV CRI CRM CUB CUW CXR CYM CYP CZE DEU DJI DMA DNK DOM DZA ECU EGY ERI ESH ESP EST ETH FIN FJI FLK FRA FRO FSM GAB GBR GEO GGY GHA GIB GIN GLP GMB GNB GNQ GRC GRD GRL GTM GUF GUM GUY HKG HMD HND HRV HTI HUN IDN IMN IND IOT IRL IRN IRQ ISL ISR ITA JAM JEY JOR JPN KAZ KEN KGZ KHM KIR KNA KOR KWT LAO LBN LBR LBY LCA LIE LKA LSO LTU LUX LVA MAC MAF MAR MCO MDA MDG MDV MEX MHL MKD MLI MLT MMR MNE MNG MNP MOZ MRT MSR MTQ MUS MWI MYS MYT NAM NCL NER NFK NGA NIC NIU NLD NOR NPL NRU NZL OMN PAK PAN PCN PER PHL PLW PNG POL PRI PRK PRT PRY PSE PYF QAT REU ROU RUS RWA SAU SCT SDN SEN SGP SGS SHN SJM SLB SLE SLV SMR SOM SPM SRB SSD STP SUR SVK SVN SWE SWZ SXM SYC SYR TCA TCD TGO THA TJK TKL TKM TLS TON TTO TUN TUR TUV TWN TZA UGA UKR UMI URY USA UZB VAT VCT VEN VGB VIR VNM VUT WLF WSM XKX YEM ZAF ZMB ZWE'.split(' '));

export function clientAddressError(address, previous = {}) {
    const field = key => String((address[key] === undefined ? previous[key] : address[key]) ?? '').trim();
    if (field('category') === 'general_public') return null;
    const country = field('country');
    const state = field('state');
    const postcode = field('postcode');
    if (!countries.has(country)) return 'Select a valid country.';
    if (country === 'MYS') {
        if (!/^(0[1-9]|1[0-6])$/.test(state)) return 'Select a Malaysian state or federal territory.';
    } else if (state !== '17') {
        return 'For addresses outside Malaysia, select Not Applicable (17) for state.';
    }
    if (!postcode && POSTCODE_REQUIRED.has(country)) return 'Postcode is required for Malaysia.';
    const result = checkPostcode(postcode, country);
    return result.valid ? null : result.message;
}
