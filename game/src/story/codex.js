// Intel codex. Owned by the Story lead (ST0).
// Entry: { id, unlockAfter (mission id), title, text } plus optional
//   kind: 'unit' | 'dossier' | 'location' | 'materiel' | 'document'
//   header: classification / routing line shown above the body in a mono face.
// Body text uses '\n\n' between paragraphs (render with white-space: pre-line).
// Everything here is written as in-world paperwork. No narrator voice.

const e = (id, unlockAfter, kind, title, header, text) => ({ id, unlockAfter, kind, title, header, text });

export const CODEX = [
  // ---------------------------------------------------------------- after M01
  e('warden', 'm01_silent_tide', 'unit', 'Task Force WARDEN',
    'SPECIAL PROGRAMS DIRECTORATE // UNIT SUMMARY // NO FOREIGN',
    'Task Force WARDEN is a deniable direct-action unit under the Special Programs Directorate. It does not appear in the order of battle, the budget or the press office\'s list of things to deny.\n\n'
    + 'Composition: a four-person assault element (WARDEN-1 to WARDEN-4), one marksman on attached overwatch (SPARROW) and one rotary-wing pilot (GULL). Tasking is issued through a single handler channel, callsign LANTERN. No other office holds WARDEN\'s locations, frequencies or schedules. This is by design.\n\n'
    + 'WARDEN operates without national markings, recovers its own casualties where it can, and has no recourse to consular assistance if captured. Members are reminded that the unit\'s existence is classified, including from their families.\n\n'
    + 'Current tasking: recovery or destruction of the launcher designated CASSIUS and identification of its buyer.'),

  e('adair', 'm01_silent_tide', 'dossier', 'Adair, R. (WARDEN-2)',
    'SPD // PERSONNEL FILE // WARDEN-2',
    'Surname: ADAIR. Forename: Rook. Rank: Sergeant. Previous unit: [REDACTED] Reconnaissance Troop.\n\n'
    + 'Selection assessor\'s note: "Candidate said eleven words across a five-day course. Nine of them were range calls. Recommend."\n\n'
    + 'Psychological review records no concerns, then adds, unprompted, that the candidate "does not seem to need anyone to know what he is thinking, which is either very healthy or not."\n\n'
    + 'Commendations: two, details withheld. Disciplinary: none. Next of kin: none listed. The emergency contact field holds a single entry in Sgt. J. Kade\'s handwriting: "Me."\n\n'
    + 'Handler\'s note: "Quiet is useful. Keep him on point." LANTERN.'),

  e('okoro', 'm01_silent_tide', 'dossier', 'Okoro, A. (WARDEN-1)',
    'SPD // PERSONNEL FILE // WARDEN-1',
    'OKORO, Ada. Captain. Commanding WARDEN for thirty-seven months, longer than any previous lead. Commissioned from the ranks after nine years as an NCO, which shows in how she briefs and in who she listens to.\n\n'
    + 'Operations completed under her command: fourteen. Personnel lost: none.\n\n'
    + 'Assessor\'s summary: "Calm to the point that subordinates assume she has a plan. Usually she does. When she does not, she says so, which is rarer and worth more."\n\n'
    + 'Captain Okoro has twice formally queried a tasking through the handler channel. Both queries were answered to her satisfaction and withdrawn. LANTERN has described her as "the most loyal officer I have ever run." She is not aware of the remark and would not take it as a compliment.'),

  e('brennan', 'm01_silent_tide', 'dossier', 'Brennan, T. (MULE)',
    'SPD // PERSONNEL FILE // WARDEN-3',
    'BRENNAN, Tomas. Staff Sergeant. Heavy weapons, demolitions, field medicine (refresher overdue). Known as MULE, a name he chose after the previous one was ruled inappropriate.\n\n'
    + 'Brennan carries the section\'s machine gun and most of its explosives. He has been observed carrying a wounded team member three kilometres while explaining the offside rule to her.\n\n'
    + 'Assessor\'s note: "Loud. Disruptive in classrooms. In the field he is the first to notice when someone has stopped talking and the last to stop talking himself. Do not mistake the noise for carelessness. His charges are always exactly where he says they are."\n\n'
    + 'Outstanding: one complaint from the range officer regarding "unnecessary quantities of plastic explosive". Brennan has appealed.'),

  e('nakamura', 'm01_silent_tide', 'dossier', 'Nakamura, I. (WIRE)',
    'SPD // PERSONNEL FILE // WARDEN-4',
    'NAKAMURA, Ivy. Corporal. Signals intelligence and network exploitation. Youngest member of WARDEN by six years.\n\n'
    + 'Recruited from a signals regiment after she found, in her own time, an intrusion on the regiment\'s network that two contracted auditors had missed for a year.\n\n'
    + 'Assessor\'s note: "Talks at twice the speed of anyone else in the room and is usually right. Needs a lead who will hear her out before deciding she is wrong."\n\n'
    + 'Field kit: hardened laptop, protocol analyser, and a cable bag nobody else is allowed to touch. Her after-action reports run long and carry appendices nobody asked for.\n\n'
    + 'Note for file: W-4 has requested read access to the Directorate\'s relay logs for "pattern work". Request declined. LANTERN.'),

  e('kade', 'm01_silent_tide', 'dossier', 'Kade, J. (SPARROW)',
    'SPD // PERSONNEL FILE // SPARROW',
    'KADE, Jonah. Sergeant. Designated marksman, attached overwatch. Grew up hunting in high country and enlisted, in his words, "to get paid for being patient". Confirmed engagements beyond eight hundred metres: classified.\n\n'
    + 'Kade calls the wind aloud before every shot, including on ranges with no spotter. This was flagged at selection as a possible compulsion. The assessor withdrew the flag after a week: "He is not talking to himself. He is talking to whoever is next to him, so they know what he knows."\n\n'
    + 'On an open net Kade rarely says anything beyond ranges, bearings and the word "set". He shares a vehicle with WARDEN-2 by preference. Neither of them has said why.'),

  e('hale', 'm01_silent_tide', 'dossier', 'Hale, M. (LANTERN)',
    'SPD // DIRECTORATE STAFF // UNCLASSIFIED SUMMARY',
    'Marcus Hale is Deputy Director of the Special Programs Directorate, responsible for sensitive operations and for the Directorate\'s contingency procurement fund.\n\n'
    + 'A career intelligence officer, he served abroad for nineteen years before coming home to rebuild a Directorate that had, in the words of a parliamentary review, "lost the confidence of everyone, including itself". Colleagues describe him as patient, courteous and impossible to rattle. He remembers the names of junior officers\' children and has never been heard to raise his voice in a meeting.\n\n'
    + 'Mr Hale personally handles the Directorate\'s most sensitive field tasking under the callsign LANTERN.\n\n'
    + 'He has twice briefed the defence committee on instability along the eastern border, warning most recently that the region is "one bad morning away from a war nobody has budgeted for."'),

  e('meridian_group', 'm01_silent_tide', 'unit', 'Meridian Group',
    'SPD // THREAT ASSESSMENT // MERIDIAN GROUP',
    'Meridian Group is a private military company registered in three jurisdictions and resident in none. Founded by former colonel Viktor Sault, it sells convoy security, site protection and "logistics solutions" to governments that cannot be seen to hire it.\n\n'
    + 'Estimated strength: 1,100 contractors from at least fourteen national armies, with a hard core of about two hundred who followed Sault out of uniform. Field sections use surveying callsigns (DATUM, AZIMUTH, PLUMB, TRAVERSE) and radio procedure that would pass inspection in any regular army.\n\n'
    + 'They are well paid, well equipped and, unusually for the trade, disciplined. Expect fire and movement, flanking and grenades. Do not expect them to panic early.\n\n'
    + 'Meridian has never been successfully prosecuted. Two inquiries into its finances were closed before completion. The reason recorded in both cases: "resource prioritisation".'),

  e('cassius', 'm01_silent_tide', 'materiel', 'CASSIUS',
    'SPD // MATERIEL // DESIGNATION CASSIUS',
    'CASSIUS is the Directorate\'s designation for a single wheeled transporter-erector-launcher of Dravic manufacture, reported missing from the Dravic army\'s Lezhno reserve depot six days before WARDEN\'s first tasking.\n\n'
    + 'The vehicle is an eight-wheel truck carrying one ballistic missile with a conventional high-explosive warhead of roughly 480 kilograms. It is not a weapon of mass destruction. It is a weapon of very large, very specific destruction: accurate to about thirty metres when fed a good survey and radar solution, and far less accurate without one. Its crew will be looking for that solution.\n\n'
    + 'The Dravic government has not reported the loss. Any launch by CASSIUS would be attributed, by every sensor that saw it, to Dravia.'),

  e('port_varna_kel', 'm01_silent_tide', 'location', 'Port Varna-Kel',
    'TARGET AREA // PORT VARNA-KEL // SOUTHERN COAST',
    'A deep-water container port handling about four hundred thousand boxes a year and asking questions about very few of them. The port is privately managed. Meridian Group holds the security contract for the outer yard and the night gate, which in practice means Meridian decides what leaves after dark.\n\n'
    + 'Key features: the dock gate; a container yard under two gantry cranes; a central warehouse; a raised control room holding the berthing and manifest systems; a fuel depot on the east quay; and a disused grain silo with clear sight lines over the whole yard.\n\n'
    + 'Sodium lighting covers the yard but not the water. Approach by boat before moonrise. The weather is mild. The tide is not.'),

  // ---------------------------------------------------------------- after M02
  e('qasr_ilan', 'm02_ash_market', 'location', 'Qasr Ilan',
    'TARGET AREA // QASR ILAN // INTERIOR',
    'A market town of about twelve thousand on the old trade road inland from Varna-Kel. It has a covered souk, a radio mast left over from the state broadcaster, a hotel that has outlived three owners, and a stone bridge over the dry river that carries the only heavy road north.\n\n'
    + 'Meridian Group runs its regional logistics from here. Fuel, vehicles, pay and paperwork all pass through the town. The company has resurfaced the roads, paid for the clinic and put a checkpoint on every approach. Most residents tolerate it. Some have no other option.\n\n'
    + 'Meridian holds rooftop positions over the market square. The radio mast carries the company\'s local command net; take it down and the sections in town go deaf.'),

  e('farouk', 'm02_ash_market', 'dossier', 'Farouk, N. (TALLY)',
    'SPD // SOURCE FILE // TALLY',
    'FAROUK, Nadia. Formerly logistics officer, Meridian Group, Qasr Ilan, four years. Responsible for fuel, transport schedules and cash across the southern region. In that role she saw every truck Meridian moved and every invoice that paid for it.\n\n'
    + 'Over eight months Farouk approached three agencies offering documents on Meridian\'s finances. Two did not reply. The third, this Directorate, logged the approach and closed it as "unreliable". The closing signature is LANTERN\'s. Meridian security detained her eleven days later.\n\n'
    + 'Recovered by WARDEN from a Meridian safehouse in Qasr Ilan, Day 2.\n\n'
    + 'Handler\'s assessment: "Motivated by grievance. She\'ll say anything to stay alive."\n\n'
    + 'WARDEN-1\'s assessment, attached: "So far, everything she has said has been true."'),

  e('armory', 'm02_ash_market', 'materiel', 'WARDEN equipment schedule',
    'WARDEN // EQUIPMENT SCHEDULE // STERILE ISSUE',
    'WARDEN draws sterile equipment: no national markings, serials removed, ammunition from mixed lots.\n\n'
    + 'Standard issue: a short-barrelled carbine for general use, optic to the operator\'s preference; a compact submachine gun for close work and vehicles; a pump-action breaching shotgun; a bolt-action marksman\'s rifle with a high-magnification scope, SPARROW\'s by default; a belt-fed light machine gun, MULE\'s by default and by temperament; and a service pistol, carried by everyone.\n\n'
    + 'Throwables: fragmentation and stun grenades, two of each per operator unless the plan says otherwise. Plans rarely say otherwise. Demolition charges are drawn per task.\n\n'
    + 'Captured weapons may be used in the field. They are not to be brought home. MULE has described this rule as "open to interpretation".'),

  // ---------------------------------------------------------------- after M03
  e('saba_fields', 'm03_glass_desert', 'location', 'Saba Fields',
    'SITE EXPLOITATION REPORT // SABA FIELDS CONTROL BUNKER',
    'Saba Fields is a state refinery in the eastern desert, taken over "for security reasons" by Meridian Group eighteen months ago and run at a loss ever since. Sandstorms close it to aircraft several days a month.\n\n'
    + 'Items recovered from the control bunker by WARDEN-4: fuel logs showing one heavy vehicle refuelled at 0340 and departed north at 0415; one Meridian handset, wiped; a duty roster printed in four languages; network captures from the bunker\'s satellite uplink.\n\n'
    + 'In the captured traffic W-4 identified a sixteen-character authentication string in the format used by this Directorate\'s handler channel. The string matches the current LANTERN code. W-4 assesses a compromise.\n\n'
    + 'WARDEN-1 referred the matter to the handler for review. Handler\'s response: "Noted. Almost certainly a spoof. Stay on the launcher."'),

  // ---------------------------------------------------------------- after M04
  e('sault', 'm04_sandglass', 'dossier', 'Sault, V. (MERIDIAN ACTUAL)',
    'SPD // THREAT PROFILE // SAULT, VIKTOR',
    'Viktor Sault, fifty-eight. Founder and commander of Meridian Group, radio callsign MERIDIAN ACTUAL.\n\n'
    + 'Former colonel. Commanded a mountain brigade for six years with distinction, then resigned his commission the week after a ceasefire he had argued against. Within a year, two hundred of his former soldiers had resigned too.\n\n'
    + 'Sault is educated, multilingual and private. He reads military history, does not drink, and has given one interview, in which he said that "a contractor is a soldier whose country has stopped pretending."\n\n'
    + 'He has been heard on open frequencies during at least four operations, apparently by choice, and addresses opponents by name when he knows them.\n\n'
    + 'Assessment: he does not make that kind of mistake by accident. Ask how he knows the names.'),

  e('rhee', 'm04_sandglass', 'dossier', 'Rhee, S. (GULL)',
    'SPD // PERSONNEL FILE // GULL',
    'RHEE, Sam. Warrant Officer. Rotary-wing pilot attached to WARDEN for insertion, extraction and close support. Over four thousand flying hours, a large share of them at night, in mountains, in weather other crews declined.\n\n'
    + 'Rhee joined WARDEN after his previous squadron was disbanded. He has not said what it did and the Directorate has not asked.\n\n'
    + 'Crew chiefs describe him as "the calmest man ever to land on one wheel". His radio procedure is textbook and very short. In debriefs he tends to answer in one sentence and leave.\n\n'
    + 'Recorded remark, after the extraction from the Saba Fields helipad under fire: "Bit of a crosswind." The aircraft took thirty-one hits.'),

  // ---------------------------------------------------------------- after M05
  e('kharzan_pass', 'm05_white_static', 'location', 'Kharzan Pass',
    'TARGET AREA // KHARZAN PASS // NORTHERN RANGE',
    'The only road over the northern range, at 2,900 metres, closed by snow five months of the year. An old early-warning radar station sits on the eastern ridge, decommissioned and reactivated twice since. Its array can still produce a survey-grade firing solution for a ballistic missile, which is why Meridian wants it.\n\n'
    + 'Below the station: a communications array, a bunker complex cut into the rock, barracks for two hundred, and a cable car that once carried miners down to the valley.\n\n'
    + 'Meridian traffic captured through W-4\'s implant on the comms array, Day 6, translated:\n\n'
    + '"Window holds for the summit. The buyer at home confirms delegation arrival times."\n\n'
    + '"Tell Datum the buyer wants the paperwork clean. Same as Varna-Kel."'),

  // ---------------------------------------------------------------- after M06
  e('kade_casualty', 'm06_iron_ladder', 'document', 'Casualty notification: Kade, J.',
    'CASUALTY NOTIFICATION // NOT FOR RELEASE',
    'Name: KADE, Jonah. Rank: Sergeant. Callsign: SPARROW. Unit: not for release. Date: Day 6. Location: not for release.\n\n'
    + 'Circumstances: killed in action while covering the withdrawal of his team by cable car. Remains: not recovered.\n\n'
    + 'Next of kin to be informed by the Directorate in the standard form. The standard form for this unit states that the deceased died in a training accident overseas.\n\n'
    + 'Attached, handwritten, signed WARDEN-1: "Sgt. Kade held the platform alone against at least twelve so that four people could leave. Nobody ordered him to. He was calling the wind for us as the car went down. I want that in the record, even if this record does not exist."\n\n'
    + 'Handler\'s annotation: "Noted."'),

  // ---------------------------------------------------------------- after M07
  e('source_analysis', 'm07_riptide', 'document', 'Source analysis: Riptide',
    'WARDEN // W-4 WORKING NOTES // NOT FOR THE HANDLER CHANNEL',
    'Prepared by W-4 for W-1.\n\n'
    + 'Question: where did the "fresh intel" that sent us back to Varna-Kel come from?\n\n'
    + 'Answer: one place. I walked the tasking packet back through every relay. It was not built from intercepts, imagery or any source we have ever been told about. It was written on a Directorate terminal and signed with the LANTERN key. The force that hit us at the warehouse was dug in before the tasking reached us, which means it was dug in before we were told to go.\n\n'
    + 'Also: the manifest at Varna-Kel was edited from a government relay on Day 1. I said so at the time. Also: the LANTERN string in Meridian traffic at Saba Fields. Also: the pull-out order at Kharzan, four minutes before we reached the plans.\n\n'
    + 'Written underneath, W-1: "Then we need proof, not feelings. Find me proof."'),

  // ---------------------------------------------------------------- after M08
  e('burn_notice', 'm08_embers', 'document', 'Directorate notice: WARDEN',
    'SPECIAL PROGRAMS DIRECTORATE // ALL STATIONS // FLASH',
    'Subject: Task Force WARDEN.\n\n'
    + 'Effective immediately, the personnel listed below are no longer acting under the authority of this Directorate. They are assessed to have gone rogue following the death of a team member and to be acting with a former Meridian Group employee. They are to be considered armed and dangerous.\n\n'
    + 'All support is withdrawn. Credentials, frequencies and safe houses are revoked. Any station encountering these individuals is to detain them and report to the Deputy Director\'s office only.\n\n'
    + 'OKORO, A. / ADAIR, R. / BRENNAN, T. / NAKAMURA, I. / RHEE, S.\n\n'
    + 'Partner services have been informed. Authorised: M. HALE, Deputy Director.\n\n'
    + 'Pencilled in the margin of a printed copy, hand unknown: "His office only. Of course."'),

  // ---------------------------------------------------------------- after M09
  e('novagrad_summit', 'm09_neon_rain', 'location', 'Novagrad and the summit',
    'DIPLOMATIC SECURITY // NOVAGRAD SUMMIT // BRIEFING',
    'Novagrad, the region\'s largest city, hosts peace talks between the Dravic Republic and its neighbours: the first direct talks since the border war. Delegations arrive on Days 10 and 11. The opening plenary is at 0700 on Day 12, in the conference hall on the river.\n\n'
    + 'Thirty-one delegations are expected, six of them led by heads of government. Embassy row runs along the main avenue. The hall is overlooked by a sixty-storey glass office tower with its own helipad.\n\n'
    + 'The talks are fragile. Every assessment agrees that one serious incident, particularly one attributable to Dravia, would end them and very likely restart the war.\n\n'
    + 'Note added by W-4: "The contingency procurement fund only pays out if there is a war to procure for. Check who runs the fund."'),

  e('weiss', 'm09_neon_rain', 'dossier', 'Weiss, C. (PRINCIPAL)',
    'DIPLOMATIC SECURITY // PRINCIPAL PROFILE',
    'Ambassador Clara Weiss, sixty-one. Senior delegate and chair of the summit\'s mediation committee. Protection codename PRINCIPAL.\n\n'
    + 'Thirty years in the foreign service, including two embassies evacuated under fire. She negotiated the original ceasefire on the eastern border and is the only delegate both sides will sit at a table with.\n\n'
    + 'Her protection detail describe her as "difficult to protect, because she will not run." She once finished a press conference while the building\'s fire alarm sounded because, as she put it, "nobody had shown me any fire."\n\n'
    + 'Threat level: elevated. Weiss has publicly called for an inquiry into private military contractors in the region and has named Meridian Group twice.'),

  // ---------------------------------------------------------------- after M10
  e('lantern_file', 'm10_glass_tower', 'document', 'Evidence file: LANTERN',
    'WARDEN // EVIDENCE FILE // THREE COPIES, ONE OFF-NETWORK',
    'Compiled by W-4.\n\n'
    + '1. Manifest, Varna-Kel, Day 1: edited from a government relay before CASSIUS shipped early.\n'
    + '2. Saba Fields, Day 4: LANTERN authentication string in Meridian traffic.\n'
    + '3. Kharzan Pass, Day 6: immediate pull-out ordered as WARDEN reached Sault\'s route plans.\n'
    + '4. Riptide, Day 8: tasking sourced to LANTERN alone. Ambush already in place.\n'
    + '5. Hotel ledger, Qasr Ilan: payments from a Meridian account to a consultancy retained by the Directorate\'s contingency procurement fund. Signature on the retainer: M. Hale.\n'
    + '6. Audio, Novagrad, Day 11. Hale, open line: "History doesn\'t remember who pulled the trigger, Sergeant. Only who won."\n\n'
    + 'Status: sufficient.\n\n'
    + 'W-1: "Now we need someone who will listen to it."'),

  e('site_meridian', 'm10_glass_tower', 'location', 'Site Meridian',
    'TARGET AREA // SITE MERIDIAN // NORTHERN STEPPE',
    'Meridian\'s name for a former strategic missile base on the northern steppe, sold off as surplus after the last arms treaty and bought through four shell companies. It was built to launch missiles. It still can.\n\n'
    + 'Layout, from plans recovered at Novagrad: a fenced perimeter with sensor towers; a motor pool; an aircraft hangar; a hardened server core running the base defence network and the silo doors; a launch control centre; and one refurbished silo, its old missile gone, rebuilt as a covered launch pit. CASSIUS can drive down the ramp, raise its missile underground and fire with nothing visible from the air until the doors open.\n\n'
    + 'Range to Novagrad: 410 kilometres. Flight time: under six minutes. Launch window: first light, Day 12. Dawn fog is common.\n\n'
    + 'Sault is believed to be on site.'),
];

export const CODEX_BY_ID = Object.fromEntries(CODEX.map((x) => [x.id, x]));
