import { bookingReferenceFromScan } from './kiosk';

describe('healthcare kiosk booking reference scanner',()=>{
  const reference='A9B22E20-45FC-4BA4-978D-ED237527916C';

  it('accepts a raw booking reference and normalises its case',()=>{
    expect(bookingReferenceFromScan(reference)).toBe(reference.toLowerCase());
  });

  it('extracts a booking reference from a QR deep link',()=>{
    expect(bookingReferenceFromScan(`https://demo.example/kiosk?appointment=${reference}`)).toBe(reference.toLowerCase());
  });

  it('rejects unrelated or malformed QR payloads',()=>{
    expect(bookingReferenceFromScan('https://example.test/not-a-booking')).toBe('');
    expect(bookingReferenceFromScan('1234')).toBe('');
  });
});
