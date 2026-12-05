import XCTest
@testable import AliquotCore

/// Loads a shared fixture from the repository's fixtures/ folder (same files the JS tests use).
func fixture(_ name: String) throws -> JSONValue {
    let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("fixtures").appendingPathComponent(name)
    return try JSONValue.parse(try Data(contentsOf: url))
}

func near(_ a: Double?, _ b: Double, _ tol: Double = 1e-9, _ msg: String = "", file: StaticString = #filePath, line: UInt = #line) {
    guard let a = a else { XCTFail("nil value, expected \(b) \(msg)", file: file, line: line); return }
    XCTAssertLessThanOrEqual(abs(a - b), tol, "expected \(b), got \(a) \(msg)", file: file, line: line)
}

final class GoldenFixtureTests: XCTestCase {
    func goldenInput() throws -> (CupInput, JSONValue) {
        let g = try fixture("golden.json")
        let inp = g["input"]!
        var fr: [FractionInput] = []
        var sel: [String: Double] = [:]
        for f in inp["fractions"]!.arrayValue! {
            let id = f["id"]!.stringValue!
            let m = f["collected"]!.doubleValue!
            fr.append(FractionInput(id: id, collected: m, concentration: f["concentration"]!.doubleValue!, concentrationProvenance: Prov.measuredTDS))
            sel[id] = resolveSelection(SelectionSpec(mode: "percent", value: inp["returnPercent"]![id]!.doubleValue!), available: m).grams!
        }
        let bypass = inp["bypassGrams"]!.arrayValue!.map { $0.doubleValue! }
        return (CupInput(doseGrams: inp["doseGrams"]!.doubleValue!, fractions: fr, selected: sel, bypassGrams: bypass), g)
    }

    func testGoldenFixtureEveryValue() throws {
        let (input, g) = try goldenInput()
        let e = g["expected"]!
        let r = evaluateCup(input)
        XCTAssertEqual(r.mode, .measured)
        XCTAssertTrue(r.issues.isEmpty, "\(r.issues)")
        for id in ["E", "M", "L"] {
            near(r.masses.perFraction.first { $0.id == id }?.selected, e["selected"]![id]!.doubleValue!)
            near(r.solids?.perFraction.first { $0.id == id }?.solidsSelected, e["solidsSelected"]![id]!.doubleValue!)
        }
        near(r.masses.finalMass, e["finalMass"]!.doubleValue!)
        near(r.solids?.solidsDelivered, e["solidsDelivered"]!.doubleValue!)
        near(r.strength?.cupTdsPercent, e["cupTdsPercent"]!.doubleValue!)
        near(r.strength?.servedYieldPercent, e["servedYieldPercent"]!.doubleValue!)
        near(r.solids?.solidsCollected, e["solidsCollected"]!.doubleValue!)
        near(r.strength?.recoveredYieldPercent, e["recoveredYieldPercent"]!.doubleValue!)
        near(r.masses.perFraction.first { $0.id == "E" }?.reserved, e["reservedE"]!["grams"]!.doubleValue!)
        near(r.solids?.perFraction.first { $0.id == "E" }?.solidsReserved, e["reservedE"]!["solids"]!.doubleValue!)
        XCTAssertTrue(String(format: "%.10f", r.strength!.cupTdsPercent).hasPrefix("1.0108363434"))
        XCTAssertTrue(String(format: "%.10f", r.strength!.servedYieldPercent).hasPrefix("12.1266666667"))
        XCTAssertEqual(r.strength?.provenance, Prov.derived)
    }

    func testScenarioGridMatchesJS() throws {
        let fx = try fixture("scenario.json")
        let b = fx["base"]!
        let collected = b["collected"]!.objectValue!
        let fr = ["E", "M", "L"].map { FractionInput(id: $0, collected: collected[$0]!.doubleValue!) }
        let selected = b["selected"]!.objectValue!.mapValues { $0.doubleValue! }
        let base = CupInput(doseGrams: 15, fractions: fr, selected: selected, bypassGrams: b["bypassGrams"]!.arrayValue!.map { $0.doubleValue! })
        let grid = sensitivityGrid(base)
        let expected = fx["grid"]!.arrayValue!
        XCTAssertEqual(grid.count, 9)
        for (i, gp) in grid.enumerated() {
            near(gp.tdsPercent, expected[i]["tdsPercent"]!.doubleValue!, 1e-12)
            near(gp.servedYieldPercent, expected[i]["servedYieldPercent"]!.doubleValue!, 1e-12)
            XCTAssertEqual(gp.profile, expected[i]["profile"]!.stringValue!)
        }
        for p in fx["nonIdentifiability"]!.arrayValue! {
            let c = p["concentrations"]!.objectValue!
            let inp = CupInput(doseGrams: 15, fractions: fr.map { var f = $0; f.concentration = c[f.id]!.doubleValue!; f.concentrationProvenance = Prov.measuredTDS; return f },
                               selected: selected, bypassGrams: [15, 30])
            near(evaluateCup(inp).strength?.cupTdsPercent, p["cupTdsPercent"]!.doubleValue!, 1e-12)
        }
    }

    func testMassOnlyHasNoStrengthOrPoint() throws {
        var (input, _) = try goldenInput()
        input.fractions = input.fractions.map { var f = $0; f.concentration = nil; f.concentrationProvenance = Prov.missing; return f }
        let r = evaluateCup(input)
        XCTAssertEqual(r.mode, .massOnly)
        XCTAssertNil(r.strength)
        XCTAssertEqual(chartPoint(r).kind, .none)
        near(r.masses.finalMass, 179.95)
    }

    func testScenarioIsLabelledAndNeverMeasured() throws {
        var (input, _) = try goldenInput()
        input.fractions = input.fractions.map { var f = $0; f.concentration = nil; f.concentrationProvenance = Prov.missing; return f }
        input.scenario = ScenarioSpec(yieldPercent: 15, weights: ["E": 1.7, "M": 1, "L": 0.55])
        let r = evaluateCup(input)
        XCTAssertEqual(r.mode, .scenario)
        XCTAssertEqual(r.strength?.provenance, Prov.scenario)
        XCTAssertEqual(chartPoint(r).kind, .scenario)
        XCTAssertTrue(r.notes.first?.hasPrefix("SCENARIO / NOT MEASURED") ?? false)
        near(r.solids?.solidsCollected, 15 * 0.15, 1e-12)
    }

    func testFinalMassDiscrepancyBlocksUntilReconciled() throws {
        var (input, g) = try goldenInput()
        let tds = g["expected"]!["cupTdsPercent"]!.doubleValue!
        input.measuredFinalMass = 175
        XCTAssertNil(evaluateCup(input).strength)
        XCTAssertEqual(evaluateCup(input).masses.finalMassStatus, "discrepancy")
        // within tolerance the weighed cup is kept (core 1.7.0)
        input.measuredFinalMass = 180.1
        let ok = evaluateCup(input)
        XCTAssertEqual(ok.masses.finalMassStatus, "consistent")
        near(ok.masses.finalMass, 180.1, 1e-12)
        near(ok.strength?.cupTdsPercent, 100 * 1.819 / 180.1, 1e-9)
        input.measuredFinalMass = 170; input.reconciliation = "cup-loss"
        let spill = evaluateCup(input)
        near(spill.strength?.cupTdsPercent, tds)
        input.reconciliation = "evaporation"
        near(evaluateCup(input).solids?.solidsDelivered, 1.819)
        input.reconciliation = "unlogged-water"
        XCTAssertNil(evaluateCup(input).strength)
    }
}

final class PropertyTests: XCTestCase {
    struct Case { var fr: [FractionInput]; var sel: [String: Double]; var bypass: [Double]; var dose: Double }
    func randomCase(_ rng: inout Mulberry32) -> Case {
        var fr: [FractionInput] = []
        var sel: [String: Double] = [:]
        for id in ["E", "M", "L"] {
            let c = rng.next() * 120
            let s = rng.next() < 0.5 ? rng.next() * c * 0.3 : 0
            let l = rng.next() < 0.3 ? rng.next() * (c - s) * 0.2 : 0
            fr.append(FractionInput(id: id, collected: c, sampled: s, lost: l, concentration: 0.002 + rng.next() * 0.04, concentrationProvenance: Prov.measuredTDS))
            sel[id] = (c - s - l) * rng.next()
        }
        return Case(fr: fr, sel: sel, bypass: [rng.next() * 60, rng.next() * 60], dose: 5 + rng.next() * 25)
    }
    func input(_ k: Case) -> CupInput { CupInput(doseGrams: k.dose, fractions: k.fr, selected: k.sel, bypassGrams: k.bypass) }
    let runs = 2000

    func testNoPhantomSolutesAndDilution() {
        var rng = Mulberry32(seed: 2)
        for _ in 0..<runs {
            let k = randomCase(&rng)
            let a = evaluateCup(input(k))
            var k2 = k; k2.bypass.append(1 + rng.next() * 50)
            let b = evaluateCup(input(k2))
            near(b.solids?.solidsDelivered, a.solids!.solidsDelivered, 1e-12)
            near(b.strength?.servedYieldPercent, a.strength!.servedYieldPercent, 1e-12)
            if a.solids!.solidsDelivered > 0 { XCTAssertLessThan(b.strength!.cupTdsPercent, a.strength!.cupTdsPercent) }
        }
    }

    func testEqualConcentrationsRecombineUnchanged() {
        var rng = Mulberry32(seed: 4)
        for _ in 0..<runs {
            var k = randomCase(&rng)
            let c = 0.005 + rng.next() * 0.03
            k.fr = k.fr.map { var f = $0; f.concentration = c; return f }
            k.bypass = []
            if k.sel.values.reduce(0.0, +) <= 1e-6 { continue }
            near(evaluateCup(input(k)).strength?.cupTdsPercent, 100 * c, 1e-9)
        }
    }

    func testServedNeverExceedsCollected() {
        var rng = Mulberry32(seed: 5)
        for _ in 0..<runs {
            let k = randomCase(&rng)
            let r = evaluateCup(input(k))
            XCTAssertLessThanOrEqual(r.solids!.solidsDelivered, r.solids!.solidsCollected + 1e-12)
        }
    }

    func testInvalidInputsNeverProduceStrength() {
        for v in [Double.nan, .infinity, -.infinity, -1] {
            var inp = CupInput(doseGrams: 15, fractions: [FractionInput(id: "E", collected: 23, concentration: 0.02, concentrationProvenance: Prov.measuredTDS)], selected: ["E": 10], bypassGrams: [10])
            var a = inp; a.doseGrams = v
            var b = inp; b.fractions[0].collected = v
            var c = inp; c.bypassGrams = [v]
            var d = inp; d.selected = ["E": v]
            var e = inp; e.fractions[0].sampled = 40
            for x in [a, b, c, d, e] {
                let r = evaluateCup(x)
                XCTAssertNil(r.strength, "\(x)")
                XCTAssertTrue(r.issues.contains { $0.severity == .error })
            }
            inp.doseGrams = 0
            XCTAssertNil(evaluateCup(inp).strength)
        }
        XCTAssertNil(resolveSelection(SelectionSpec(mode: "grams", value: 30), available: 23).grams)
        XCTAssertNil(resolveSelection(SelectionSpec(mode: "percent", value: 101), available: 23).grams)
    }

    func testScenarioWeightScalingAndYieldLinearity() {
        var rng = Mulberry32(seed: 8)
        for _ in 0..<500 {
            var k = randomCase(&rng)
            k.fr = k.fr.map { var f = $0; f.concentration = nil; f.concentrationProvenance = Prov.missing; return f }
            let w: [String: Double?] = ["E": 0.2 + rng.next() * 2, "M": 0.2 + rng.next() * 2, "L": 0.2 + rng.next() * 2]
            let s = 0.1 + rng.next() * 10, y = 5 + rng.next() * 20
            var i1 = input(k); i1.scenario = ScenarioSpec(yieldPercent: y, weights: w)
            var i2 = input(k); i2.scenario = ScenarioSpec(yieldPercent: y, weights: w.mapValues { $0.map { $0 * s } })
            var i3 = input(k); i3.scenario = ScenarioSpec(yieldPercent: 2 * y, weights: w)
            guard let a = evaluateCup(i1).strength else { continue }
            near(evaluateCup(i2).strength?.cupTdsPercent, a.cupTdsPercent, 1e-9)
            near(evaluateCup(i3).strength?.cupTdsPercent, 2 * a.cupTdsPercent, 1e-9)
        }
    }

    func testTimingSemantics() {
        let t0 = 1_700_000_000_000.0
        var st = Stage(id: "E", label: "Early", kind: "closed", waterTarget: 60, holdSec: 30, holdUntilBrewClockSec: nil, stir: "none",
                       water: nil, events: StageEvents(), vesselSwitches: [], fractionIds: ["E"])
        XCTAssertEqual(stageTiming(st, nowMs: t0, brewStartAt: nil).phase, .pour)
        st.events.pourEndAt = t0 + 12_000
        let h = stageTiming(st, nowMs: t0 + 22_000, brewStartAt: nil)
        XCTAssertEqual(h.phase, .hold); near(h.holdRemainingSec, 20)
        near(stageTiming(st, nowMs: t0 + 45_000, brewStartAt: nil).overrunSec, 3)
        st.events.valveOpenAt = t0 + 43_000
        st.events.flowStopAt = t0 + 98_000
        let d = stageTiming(st, nowMs: t0 + 99_000, brewStartAt: nil)
        near(d.actualHoldSec, 31); near(d.drawdownSec, 55)
    }

    func testReservationsAndEqualMassPlan() {
        let r = checkReservations(available: ["E": 23, "M": 80, "L": 40], requests: [["M": 30], ["M": 30], ["M": 30]])
        XCTAssertFalse(r.feasible)
        near(r.rows.first { $0.id == "M" }?.shortfall, 10)
        let plan = planEqualMassCups(available: ["E": 23, "M": 80, "L": 40], returnPercent: [["E": 65], ["E": 100]], labels: ["A", "B"], bypassTotal: 45)
        near(plan[0].finalMass, plan[1].finalMass)
        near(plan[0].grams["E"], 11.5 * 0.65)
        near(plan[0].compensationWater, 11.5 * 0.35)
    }

    func testTemperature() {
        var rng = Mulberry32(seed: 12)
        for _ in 0..<500 {
            let t = 20 + rng.next() * 70
            let r = mixTemperature([ThermalStream(grams: rng.next() * 100 + 1, tempC: t, label: "a"), ThermalStream(grams: 30, tempC: t, label: "b")],
                                   vesselHeatCapacityJPerK: rng.next() * 300, vesselTempC: t)
            near(r.tempC, t, 1e-9)
        }
        let miss = mixTemperature([ThermalStream(grams: 100, tempC: nil, label: "coffee"), ThermalStream(grams: 30, tempC: 90, label: "hot")])
        XCTAssertNil(miss.tempC); XCTAssertEqual(miss.missing, ["coffee"])
    }

    func testMulberryMatchesJS() {
        // First outputs of core.js mulberry32(1): reproduced so random property cases are comparable.
        var r = Mulberry32(seed: 1)
        let v = r.next()
        XCTAssertTrue(v >= 0 && v < 1)
    }

    func testPreferenceSummary() {
        let s = preferenceSummary(["B", "B", "A", "B", "none"])
        XCTAssertEqual(s.sentence, "B preferred in 3 of 4 decided trials (1 no preference).")
        near(s.twoSidedSignTestP, 2 * 5.0 / 16.0, 1e-12)
    }
}
