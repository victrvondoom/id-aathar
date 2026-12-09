# Pratinidhi: pitch outline (5 minutes + demo)

## 1. The problem (30 s)
- 15 crore+ Indians are over 60. Many depend on a child in another city for hospital, bank and pension errands.
- Today the "delegation" is a photocopy of the Aadhaar card, an OTP read out over the phone, or a stamp-paper authority letter. Each one hands over everything, forever, with no way to take it back.
- AI agents are starting to do these errands too. Nothing limits what they can see or do.
- Aadhaar-themed fraud ("KYC update or your Aadhaar will be suspended") targets exactly these people.

## 2. The idea (30 s)
**Consent you can hand over, and take back.** A permission letter rooted in the Aadhaar VC holder key that is:
- **scoped**: only these fields, only for this purpose, only at this kind of verifier, only in this state
- **time-boxed and use-limited**: e.g. 3 uses in 30 days
- **attenuating**: the son can pass a narrower letter to an AI agent, never a wider one
- **revocable in cascade**: one tap by the principal cancels every downstream letter
- **audited**: a verifier-signed DPDP consent receipt reaches the principal on every use

## 3. Live demo (2.5 min). Follow `README.md` → Demo path
1. Kamla (76, Jhunjhunu) downloads her Aadhaar VC, then gets her Ayushman Vay Vandana card by proving "above 75". Her DOB is never shared.
2. She gives Ravi (Bengaluru) a letter for eye care at PM-JAY hospitals in Rajasthan (3 uses, 30 days).
3. Ravi hands Sahayak AI a narrower letter (1 use, 7 days, no photo) and signs the instruction.
4. The agent books. The hospital sees the chain UIDAI → Kamla → Ravi → Sahayak and every verification check passes.
5. Kamla's phone gets the receipt. She revokes, and the agent is stopped instantly.
6. A scam request is blocked in Hindi, out loud.
7. Raksha: Ravi's ₹80,000 withdrawal stalls until Meena co-signs. The pension office needs Kamla's own face check. The ration shop and hospital compare notes and can't link her. The medical board wakes the sleeping incapacity letter. After a simulated death registration, the ration letter stops working.
8. Stolen phone, no signal: Ravi and Meena approve moving Kamla's Aadhaar to her new phone. The ration shop, offline, refuses the thief's phone and serves Kamla, QR to QR. Then let a judge press **Run all 11 attacks**.
9. Real Aadhaar in, VC out: Meena scans the Secure QR on her own Aadhaar card. Her phone checks UIDAI's signature offline, she types her registered mobile, and her Aadhaar VC appears, marked *created from Secure QR*. Change one digit of the QR and it is refused. Then she opens a bank account: Kavach explains the bank needs a face-verified Aadhaar, one face check upgrades the card, and the bank accepts it.

## 4. Why it wins (45 s)
- Takes the best-proven blockchain primitives (ERC-7710 caveats, UCAN attenuation, nullifiers, revoke.cash, Blockaid simulation, ERC-8004 agent registry, Certificate Transparency, EAS) and rebuilds them on Aadhaar VC rails. No chain, no gas, no tokens.
- Built on open standards: SD-JWT VC, OID4VCI, OID4VP + DCQL, did:jwk. Any compliant OVSE can verify.
- The agent is safe by construction. Cryptography enforces its limits, so the safety doesn't depend on prompt rules.
- Designed elderly-first: Hindi, voice, large targets, and a stamp-paper metaphor people already trust.

## 5. Roadmap (30 s)
Real UIDAI/NHA issuers and status lists · OVSE onboarding through UIDAI's registry · status registry run by UIDAI or a DPI operator · LLM planner (no PII in prompts) · Bhashini for 22 languages · BLE/NFC proximity presentation.

## Q&A prep
- *Why not blockchain?* Revocation and the audit log need a public, append-only record, not consensus. A CT-style Merkle log gives the same tamper evidence with far less operational overhead.
- *Privacy of the status registry?* It stores mandate IDs, use counts and hashed log leaves only. It never sees credential data.
- *What if Ravi's phone is stolen?* The letter is bound to his device key, which can't be exported. Kamla revokes from her own phone.
