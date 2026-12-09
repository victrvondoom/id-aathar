import * as C from '@pratinidhi/core';

/** Fictional demo residents. No real Aadhaar data. Photo is a generated SVG avatar. */
const avatar = (initials: string, hue: number) =>
  'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 112"><rect width="96" height="112" fill="hsl(${hue} 35% 88%)"/><circle cx="48" cy="42" r="22" fill="hsl(${hue} 30% 55%)"/><rect x="14" y="72" width="68" height="40" rx="30" fill="hsl(${hue} 30% 55%)"/><text x="48" y="49" font-size="18" text-anchor="middle" fill="#fff" font-family="sans-serif">${initials}</text></svg>`).toString('base64');

interface Resident {
  id: string; demoUid: string; ResidentName: string; LocalResidentName: string; dob: string; gender: 'M' | 'F';
  address: { House: string; Street: string; Vtc: string; District: string; State: string; Pincode: string }; stateCode: string; photo: string; mobile: string;
}
const base: Resident[] = [
  { id: 'kamla', demoUid: 'xxxx-xxxx-4821', ResidentName: 'Kamla Devi', LocalResidentName: 'कमला देवी', dob: '1950-03-14', gender: 'F',
    address: { House: '14', Street: 'Gandhi Chowk', Vtc: 'Jhunjhunu', District: 'Jhunjhunu', State: 'Rajasthan', Pincode: '333001' }, stateCode: 'RJ', photo: avatar('KD', 280), mobile: '9000004821' },
  { id: 'ravi', demoUid: 'xxxx-xxxx-1937', ResidentName: 'Ravi Kumar', LocalResidentName: 'रवि कुमार', dob: '1984-07-22', gender: 'M',
    address: { House: '402', Street: '5th Cross, HSR Layout', Vtc: 'Bengaluru', District: 'Bengaluru Urban', State: 'Karnataka', Pincode: '560102' }, stateCode: 'KA', photo: avatar('RK', 170), mobile: '9000001937' },
  { id: 'meena', demoUid: 'xxxx-xxxx-6402', ResidentName: 'Meena Sharma', LocalResidentName: 'मीना शर्मा', dob: '1979-11-02', gender: 'F',
    address: { House: 'B-7', Street: 'Kothrud', Vtc: 'Pune', District: 'Pune', State: 'Maharashtra', Pincode: '411038' }, stateCode: 'MH', photo: avatar('MS', 30), mobile: '9000006402' },
];

export const RESIDENTS = base.map((r) => ({
  ...r,
  claims(now: Date): Record<string, unknown> {
    const age = C.ageOn(r.dob, now);
    return {
      ResidentName: r.ResidentName, LocalResidentName: r.LocalResidentName, Dob: r.dob, Gender: r.gender, ResidentImage: r.photo,
      MaskedUID: r.demoUid, Address: r.address, District: r.address.District, State: r.stateCode, Pincode: r.address.Pincode,
      AgeAbove18: age >= 18, AgeAbove50: age >= 50, AgeAbove60: age >= 60, AgeAbove75: age >= 75,
    };
  },
}));
