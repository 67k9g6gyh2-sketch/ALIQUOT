import XCTest
@testable import AliquotCore

/// Parity with core.js percolationInput / simulatePercolation (fixtures/percolation.json) and the HyTrac recipe.
final class PercolationTests: XCTestCase {
    func session() throws -> Session { try fixture("percolation.json")["session"]!.decode(Session.self) }

    func percolation(_ v: JSONValue) -> ExtractionModel.Percolation {
        ExtractionModel.Percolation(
            startAt: v["startAt"]!.doubleValue!, pourEndAt: v["pourEndAt"]!.doubleValue!, flowStopAt: v["flowStopAt"]!.doubleValue!,
            waterGrams: v["waterGrams"]!.doubleValue!, retentionGPerG: v["retentionGPerG"]!.doubleValue!,
            pours: v["pours"]!.arrayValue!.map { ExtractionModel.Pour(startAt: $0["startAt"]!.doubleValue!, endAt: $0["endAt"]!.doubleValue!, grams: $0["grams"]!.doubleValue!) },
            switches: v["switches"]!.arrayValue!.map { $0.doubleValue! },
            fractions: v["fractions"]!.arrayValue!.map { (id: $0["id"]!.stringValue!, collected: $0["collected"]!.doubleValue!) })
    }

    func testInputParityWithJS() throws {
        let fx = try fixture("percolation.json")
        let mi = ExtractionModel.input(from: try session())
        XCTAssertEqual(mi.reasons, [])
        XCTAssertEqual(mi.assumptions, fx["assumptions"]!.arrayValue!.map { $0.stringValue! })
        let p = try XCTUnwrap(mi.input?.percolation)
        let e = percolation(fx["input"]!["percolation"]!)
        XCTAssertEqual(p.pours, e.pours)
        XCTAssertEqual(p.switches, e.switches)
        near(p.retentionGPerG, e.retentionGPerG, 1e-15)
        XCTAssertEqual(p.fractions.map { $0.id }, ["E", "M", "L"])
    }

    func testEstimateParityWithJS() throws {
        let fx = try fixture("percolation.json")
        let s = try session()
        let est = ExtractionModel.estimate(session: s, cupInput: cupInput(from: s, cupId: s.cups[0].id)!)
        XCTAssertTrue(est.ok, est.reasons.joined(separator: "; "))
        XCTAssertEqual(est.mode, "percolation")
        XCTAssertEqual(est.runs, 27)
        let c = fx["estimate"]!["central"]!
        for id in ["E", "M", "L"] { near(est.central?.concentrations[id], fx["central"]!["concentrations"]![id]!.doubleValue!, 1e-13, id) }
        near(est.central?.cupTdsPercent, c["cupTdsPercent"]!.doubleValue!, 1e-11)
        near(est.central?.servedYieldPercent, c["servedYieldPercent"]!.doubleValue!, 1e-11)
        near(est.central?.groundsExtractionPercent, c["groundsExtractionPercent"]!.doubleValue!, 1e-11)
        let r = fx["estimate"]!["range"]!["cupTdsPercent"]!.arrayValue!
        near(est.cupTds?.lowerBound, r[0].doubleValue!, 1e-11)
        near(est.cupTds?.upperBound, r[1].doubleValue!, 1e-11)
        near(est.ratioSlope, fx["estimate"]!["ratioSlope"]!.doubleValue!, 1e-15)
        // Early drips are the strong ones (the concept the recipe relies on).
        let k = try XCTUnwrap(est.central?.concentrations)
        XCTAssertGreaterThan(k["E"]!, 2 * k["M"]!)
        XCTAssertGreaterThan(k["E"]!, 2 * k["L"]!)
    }

    func testLeeChangBenchmarkCalibration() throws {
        let b = try fixture("percolation.json")["benchmark"]!
        let inp = ExtractionModel.Input(doseGrams: b["input"]!["doseGrams"]!.doubleValue!, stages: [], percolation: percolation(b["input"]!["percolation"]!))
        let sim = ExtractionModel.simulate(inp, ExtractionModel.percCentral)
        near(sim.concentrations["C"].map { 100 * $0 }, b["centralTdsPercent"]!.doubleValue!, 1e-11)
        near(sim.concentrations["C"].map { 100 * $0 }, 1.45, 0.01, "Lee & Chang 2026 medium grind")
    }

    func testConservationAcrossGrid() throws {
        let s = try session()
        let inp = try XCTUnwrap(ExtractionModel.input(from: s).input)
        for p in ExtractionModel.percGrid {
            let sim = ExtractionModel.simulate(inp, p)
            XCTAssertTrue(sim.ok)
            near(sim.drainedSolids + sim.remainingExtractable, ExtractionModel.emax * s.dose.valueGrams, 1e-9)
        }
    }

    func testRefusesMissingSwitch() throws {
        var s = try session()
        s.stages[0].vesselSwitches.removeLast()
        let mi = ExtractionModel.input(from: s)
        XCTAssertNil(mi.input)
        XCTAssertEqual(mi.reasons, ["Percolation: 2 vessel switches expected, 1 logged"])
    }

    func testStageTiming() throws {
        var st = try session().stages[0]
        st.events = StageEvents()
        XCTAssertEqual(stageTiming(st, nowMs: 5, brewStartAt: nil).started, false)
        st.events.pourStartAt = 1000
        var tm = stageTiming(st, nowMs: 31_000, brewStartAt: 1000)
        XCTAssertEqual(tm.phase, .pour); XCTAssertEqual(tm.elapsedSec, 30)
        st.events.pourEndAt = 81_000
        tm = stageTiming(st, nowMs: 101_000, brewStartAt: 1000)
        XCTAssertEqual(tm.phase, .draining); XCTAssertEqual(tm.drainElapsedSec, 20); XCTAssertEqual(tm.elapsedSec, 100)
        st.events.flowStopAt = 156_000
        tm = stageTiming(st, nowMs: 200_000, brewStartAt: 1000)
        XCTAssertEqual(tm.phase, .drained); XCTAssertEqual(tm.drawdownSec, 75); XCTAssertEqual(tm.brewSec, 155)
    }

    func testHyTracRecipeAndSessionCarryTheSchedule() {
        let r = Recipes.template("hytrac-p1")!
        XCTAssertEqual(r.stages.count, 1)
        XCTAssertEqual(r.stages[0].pulses?.map { $0.toGrams }, [45, 130, 210])
        XCTAssertEqual(r.stages[0].switchAtSec, [55, 105])
        let s = Recipes.newSession(r, setup: Recipes.Setup(recipe: r), appVersion: "t", id: "x", now: 1)
        XCTAssertEqual(s.stages[0].kind, "percolation")
        XCTAssertEqual(s.stages[0].pulses, r.stages[0].pulses)
        XCTAssertEqual(s.fractions.map { $0.id }, ["E", "M", "L"])
    }
}
