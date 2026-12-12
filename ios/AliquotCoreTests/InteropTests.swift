import XCTest
@testable import AliquotCore

/// Cross-edition guarantees: canonical JSON, checksums, web-export import, recipes, scale protocol.
final class CanonicalJSONTests: XCTestCase {
    func testNumberVectorsMatchJS() throws {
        let v = try fixture("canonical-vectors.json")
        for n in v["numbers"]!.arrayValue! {
            XCTAssertEqual(try CanonicalJSON.number(n["value"]!.doubleValue!), n["canonical"]!.stringValue!, "value \(n["value"]!)")
        }
        XCTAssertEqual(try CanonicalJSON.string(v["object"]!), v["objectCanonical"]!.stringValue!)
        XCTAssertEqual(CanonicalJSON.sha256Hex(v["objectCanonical"]!.stringValue!), v["objectSha256"]!.stringValue!)
        XCTAssertThrowsError(try CanonicalJSON.number(.nan))
    }

    func testWeb19FieldsSurviveTheRoundTrip() throws {
        // a brew repeated from another, with a cup made by the Blend Designer: nothing may be lost on the way through
        let exp = try fixture("web-export-sample.json")
        guard case .object(var s0) = Journal.validateImport(exp).sessions[0], case .array(var cups) = s0["cups"]!,
              case .object(var c0) = cups[0] else { return XCTFail("sample export changed shape") }
        s0["repeatOf"] = .string("earlier-brew")
        c0["design"] = .object(["mode": .string("water"), "waterGrams": .number(22.5), "percent": .object(["E": .number(70)])])
        cups[0] = .object(c0); s0["cups"] = .array(cups)
        let raw = JSONValue.object(s0)
        let s = try raw.decode(Session.self)
        XCTAssertEqual(s.repeatOf, "earlier-brew")
        XCTAssertNotNil(s.cups[0].design)
        let back = try JSONValue.from(s)
        XCTAssertEqual(try CanonicalJSON.string(back.strippingNulls()), try CanonicalJSON.string(raw.strippingNulls()))
    }

    func testWeb110FieldsSurviveTheRoundTrip() throws {
        // web 1.10 lab notebook: edit history, bean record, unplanned pours, reasons, cup changes, aliquots,
        // pleasantness scores and room-temperature rounds must all survive web → native → web
        let exp = try fixture("web-export-sample.json")
        guard case .object(var s0) = Journal.validateImport(exp).sessions[0],
              case .array(var cups) = s0["cups"]!, case .object(var c0) = cups[0],
              case .array(var stages) = s0["stages"]!, case .object(var st0) = stages[0],
              case .array(var fracs) = s0["fractions"]!, case .object(var f0) = fracs[0],
              case .array(var tastings) = s0["tastings"]!, case .object(var t0) = tastings[0],
              case .object(var bean) = s0["bean"]!, case .object(var eq) = s0["equipment"]!,
              case .array(var allocs) = c0["allocations"]!, case .object(var a0) = allocs[0] else { return XCTFail("sample export changed shape") }
        let rev: JSONValue = .object(["id": .string("rev-1"), "at": .number(1795824300000), "op": .string("set"),
            "path": .array([.string("dose"), .string("valueGrams")]), "from": .number(15), "to": .number(15.2), "index": .null, "reason": .string("reweighed"), "label": .string("Dose")])
        s0["revisions"] = .array([rev]); s0["tags"] = .array([.string("dilution")]); s0["conclusion"] = .string("Dilute first."); s0["duplicateOf"] = .string("orig")
        bean["origin"] = .string("Mt. Apo, Philippines"); bean["variety"] = .string("Catimor"); bean["process"] = .string("honey"); bean["roastLevel"] = .string("light"); bean["roastDate"] = .string("2026-11-20")
        s0["bean"] = .object(bean); eq["waterTdsPpm"] = .number(52); s0["equipment"] = .object(eq)
        st0["extraPours"] = .array([.object(["id": .string("pour-1"), "grams": .number(10), "at": .number(1795824001000), "note": .string("")])])
        st0["skipped"] = .bool(false)
        st0["water"] = .object(["valueGrams": .number(70), "provenance": .string("scenario"), "origin": .string("pours"), "baseNominal": .bool(true), "recordedAt": .number(1795824001000), "note": .string("planned 60 g + 10 g extra")])
        stages[0] = .object(st0); s0["stages"] = .array(stages)
        f0["transactions"] = .array([.object(["id": .string("x1"), "type": .string("loss"), "reason": .string("discard"), "grams": .number(2), "at": .number(1795824290000), "note": .string("Discarded")])])
        fracs[0] = .object(f0); s0["fractions"] = .array(fracs)
        a0["edited"] = .bool(true); allocs[0] = .object(a0); c0["allocations"] = .array(allocs)
        c0["measuredTempC"] = .number(68)
        c0["mods"] = .array([.object(["id": .string("mod-1"), "at": .number(1795824400000), "label": .string("+36.2 g water"), "water": .array([.object(["grams": .number(36.2), "tempC": .number(92), "label": .string("Hot water")])]),
            "fractions": .array([]), "removeGrams": .null, "note": .string(""), "reading": .object(["value": .number(0.0146), "provenance": .string("measured_tds"), "instrument": .string("DiFluid R2 Extract"), "recordedAt": .number(1795824500000)])])])
        c0["other"] = .array([.object(["id": .string("src"), "label": .string("From Cup"), "grams": .number(30), "solidsGrams": .number(0.54), "solidsBasis": .string("derived"),
            "beverageYieldPercent": .number(17.976), "sourceCupId": .string("cup1"), "sourceStateId": .string("base")])])
        cups[0] = .object(c0); s0["cups"] = .array(cups)
        t0["quality"] = .object(["bitterness": .number(4)]); t0["stateId"] = .string("mod-1"); t0["roundLabel"] = .string("room"); t0["mode"] = .string("advanced")
        tastings[0] = .object(t0); s0["tastings"] = .array(tastings)
        s0["preferences"] = .array([.object(["id": .string("p1"), "at": .number(1795824600000), "round": .null, "roundLabel": .string("room"), "preferredCupId": .string("cup1"), "codes": .array([])])])
        let raw = JSONValue.object(s0)
        let s = try raw.decode(Session.self)
        XCTAssertEqual(s.tags, ["dilution"])
        XCTAssertEqual(s.bean.variety, "Catimor")
        XCTAssertEqual(s.equipment.waterTdsPpm, 52)
        XCTAssertEqual(s.fractions[0].transactions[0].reason, "discard")
        XCTAssertEqual(s.tastings[0].quality?["bitterness"], 4)
        XCTAssertNotNil(s.cups[0].mods)
        let back = try JSONValue.from(s)
        XCTAssertEqual(try CanonicalJSON.string(back.strippingNulls()), try CanonicalJSON.string(raw.strippingNulls()))
    }

    func testWeb111FieldsSurviveTheRoundTrip() throws {
        // web 1.11 bloom titration: a server shared by two phases and collected straight into the cup,
        // cumulative server readings, edited phases, and the fixed-output target must survive web → native → web
        let exp = try fixture("web-export-sample.json")
        guard case .object(var s0) = Journal.validateImport(exp).sessions[0],
              case .array(var cups) = s0["cups"]!, case .object(var c0) = cups[0],
              case .array(var stages) = s0["stages"]!, case .object(var st1) = stages[1],
              case .array(var fracs) = s0["fractions"]!, case .object(var f1) = fracs[1],
              case .array(var allocs) = c0["allocations"]!, case .object(var a0) = allocs[0],
              case .array(var steps) = c0["steps"]!, case .object(var p0) = steps[0] else { return XCTFail("sample export changed shape") }
        f1["stageIds"] = .array([.string("M"), .string("L")]); f1["shared"] = .bool(true); f1["directToCup"] = .string("cup1")
        fracs[1] = .object(f1); s0["fractions"] = .array(fracs)
        st1["vesselReading"] = .object(["grams": .number(115), "phaseGrams": .number(45), "fractionId": .string("M"), "at": .number(1795824100000), "provenance": .string("observed_manual")])
        st1["added"] = .bool(true); st1["mergedFrom"] = .array([.string("M"), .string("P1")]); st1["splitFrom"] = .string("M")
        stages[1] = .object(st1); s0["stages"] = .array(stages)
        a0["direct"] = .bool(true); allocs[0] = .object(a0); c0["allocations"] = .array(allocs)
        p0["direct"] = .bool(true); steps[0] = .object(p0); c0["steps"] = .array(steps)
        c0["output"] = .object(["mode": .string("output"), "targetGrams": .number(185), "bloomFractionId": .string("B"), "bloomRoomGrams": .number(15),
            "bloomFirstGrams": .number(5), "bloomSteps": .array([.number(1), .number(2.5), .number(5)]), "serveTempC": .number(58)])
        c0["mods"] = .array([.object(["id": .string("mod-b1"), "at": .number(1795824400000), "kind": .string("bloom"), "water": .array([]),
            "fractions": .array([.object(["fractionId": .string("E"), "grams": .number(5)])]), "removeGrams": .null, "note": .string("bloom titration")])])
        cups[0] = .object(c0); s0["cups"] = .array(cups)
        let raw = JSONValue.object(s0)
        let s = try raw.decode(Session.self)
        XCTAssertEqual(s.fractions[1].stageIds, ["M", "L"])
        XCTAssertEqual(s.fractions[1].directToCup, "cup1")
        XCTAssertEqual(s.cups[0].allocations[0].direct, true)
        XCTAssertNotNil(s.cups[0].output)
        let back = try JSONValue.from(s)
        XCTAssertEqual(try CanonicalJSON.string(back.strippingNulls()), try CanonicalJSON.string(raw.strippingNulls()))
    }

    func testWebExportValidatesDecodesAndRoundTrips() throws {
        let exp = try fixture("web-export-sample.json")
        let check = Journal.validateImport(exp)
        XCTAssertTrue(check.ok, check.problems.joined(separator: "; "))
        XCTAssertEqual(check.sessions.count, 1)
        let raw = check.sessions[0]
        let s = try raw.decode(Session.self)
        XCTAssertEqual(s.recipe.id, "v4.2")
        XCTAssertEqual(s.fractions.map { $0.collected?.valueGrams }, [23, 80, 40])
        // lossless: re-encoding gives the same tree (null and absent are equivalent in the schema)
        let back = try JSONValue.from(s)
        XCTAssertEqual(try CanonicalJSON.string(back.strippingNulls()), try CanonicalJSON.string(raw.strippingNulls()))
        // the web edition's measured cup: E 15.0 g (reading 135.0), evaporation-reconciled to 170 g
        let ev = evaluate(s, cupId: s.cups[0].id)!
        XCTAssertEqual(ev.mode, .measured)
        near(ev.strength?.cupTdsPercent, 100 * (15 * 0.02 + 80 * 0.015 + 40 * 0.008) / 170, 1e-9)
        // tampering is detected
        var tampered = exp
        if case .object(var o) = tampered, case .object(var p) = o["payload"]!, case .array(var ss) = p["sessions"]!,
           case .object(var s0) = ss[0] {
            s0["notes"] = .string("edited")
            ss[0] = .object(s0); p["sessions"] = .array(ss); o["payload"] = .object(p); tampered = .object(o)
        }
        XCTAssertFalse(Journal.validateImport(tampered).ok)
        XCTAssertTrue(Journal.validateImport(.object(["something": .string("else")])).legacy)
    }

    func testNativeExportRoundTripAndMerge() throws {
        let exp = try fixture("web-export-sample.json")
        let s = try exp["payload"]!["sessions"]!.arrayValue![0].decode(Session.self)
        let native = try Journal.buildExport(sessions: [s], legacy: [], waters: nil, appVersion: "test")
        let data = try Journal.encodeFile(native)
        let reread = try JSONValue.parse(data)
        XCTAssertTrue(Journal.validateImport(reread).ok, Journal.validateImport(reread).problems.joined(separator: "; "))
        let plan = Journal.planMerge(existing: [s], incoming: reread["payload"]!["sessions"]!.arrayValue!)
        XCTAssertEqual(plan.skip, [s.id])
        XCTAssertTrue(plan.add.isEmpty && plan.conflicts.isEmpty)
        let csv = Journal.csv([s])
        XCTAssertTrue(csv.hasPrefix("session_id,"))
        XCTAssertEqual(csv.components(separatedBy: "\r\n").filter { !$0.isEmpty }.count, 4)
    }
}

final class RecipeTests: XCTestCase {
    func testSwiftRecipesEqualJSRecipes() throws {
        let fx = try fixture("recipes.json")
        let js = try fx["recipes"]!.decode([RecipeTemplate].self)
        XCTAssertEqual(js, Recipes.all)
        let v = Recipes.template("v4.2")!
        XCTAssertEqual(v.stages.map { $0.waterGrams }, [60, 80, 40])
        XCTAssertEqual(v.stages.map { $0.holdSec }, [30, 120, 30])
    }

    func testNewSessionShape() {
        let r = Recipes.template("v4.2")!
        let s = Recipes.newSession(r, setup: Recipes.Setup(recipe: r), appVersion: "t", id: "x", now: 1)
        XCTAssertEqual(s.fractions.map { $0.id }, ["E", "M", "L"])
        XCTAssertEqual(s.dose.provenance, Prov.nominal)
        XCTAssertEqual(s.cups.count, 1)
        XCTAssertEqual(inventory(s)["E"]?.collected, nil)
    }
}

final class ScaleProtocolTests: XCTestCase {
    func testCRCCatalogueCheckValues() throws {
        let bytes = Array("123456789".utf8)
        XCTAssertEqual(CRC16.modbus(bytes), 0x4B37)
        XCTAssertEqual(CRC16.cms(bytes), 0xAEE7)
        let fx = try fixture("timemore-frames.json")
        near(fx["crcCheck"]!["modbus"]!.doubleValue!, 0x4B37)
        near(fx["crcCheck"]!["cms"]!.doubleValue!, 0xAEE7)
    }

    func hexBytes(_ s: String) -> [UInt8] {
        var out: [UInt8] = []
        var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            out.append(UInt8(s[i..<j], radix: 16)!)
            i = j
        }
        return out
    }

    func testDecodesAllVariantFramesFromJSReference() throws {
        let fx = try fixture("timemore-frames.json")
        for f in fx["frames"]!.arrayValue! {
            var p = TimemoreFrameParser()
            let frames = p.feed(hexBytes(f["hex"]!.stringValue!))
            XCTAssertEqual(frames.count, 1)
            XCTAssertEqual(frames[0].crcVariant.rawValue, f["variant"]!.stringValue!)
            let w = TimemoreFrameParser.decodeWeight(frames[0])!
            XCTAssertEqual(Double(w.weightRaw), f["expect"]!["weightRaw"]!.doubleValue!)
            XCTAssertEqual(Double(w.flowRaw), f["expect"]!["flowRaw"]!.doubleValue!)
            XCTAssertEqual(Double(w.timerSec), f["expect"]!["timerSec"]!.doubleValue!)
            XCTAssertEqual(w.overload, f["expect"]!["overload"]!.doubleValue! != 0)
        }
    }

    func testFragmentationGarbageAndCorruption() throws {
        let fx = try fixture("timemore-frames.json")
        let good = hexBytes(fx["frames"]!.arrayValue![0]["hex"]!.stringValue!)
        var p = TimemoreFrameParser()
        XCTAssertTrue(p.feed([0x00, 0x13] + Array(good[0..<5])).isEmpty)        // garbage + partial frame
        XCTAssertEqual(p.feed(Array(good[5...]) + good).count, 2)               // rest + a second full frame
        var corrupt = good; corrupt[8] ^= 0xFF
        var q = TimemoreFrameParser()
        XCTAssertTrue(q.feed(corrupt).isEmpty)
        XCTAssertGreaterThan(q.checksumFailures, 0)
        XCTAssertEqual(q.feed(good).count, 1)                                    // resynchronises
    }

    func testCalibrationInferenceIsConservative() {
        XCTAssertEqual(ScaleCalibration.inferDivisor(raw: 2340, displayedGrams: 23.4), 100)
        XCTAssertEqual(ScaleCalibration.inferDivisor(raw: 234, displayedGrams: 23.4), 10)
        XCTAssertNil(ScaleCalibration.inferDivisor(raw: 2340, displayedGrams: 50))
        XCTAssertNil(ScaleCalibration.inferDivisor(raw: 5, displayedGrams: 0.5))   // too small to tell
    }

    func testStableWeightDetector() {
        var d = StableWeightDetector()
        for i in 0..<12 { d.add(t: Double(i) * 0.1, grams: 23.0 + (i % 2 == 0 ? 0.05 : -0.05)) }
        if case .stable(let g) = d.state(now: 1.15) { near(g, 23.0, 0.06) } else { XCTFail("expected stable") }
        d.add(t: 1.2, grams: 30)
        if case .moving = d.state(now: 1.25) {} else { XCTFail("expected moving") }
        if case .stale = d.state(now: 5) {} else { XCTFail("expected stale") }
    }
}
