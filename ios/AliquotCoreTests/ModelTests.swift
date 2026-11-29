import XCTest
@testable import AliquotCore

final class ExtractionModelTests: XCTestCase {
    func check(_ est: ExtractionModel.Estimate, _ e: JSONValue, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(est.ok, est.reasons.joined(separator: "; "), file: file, line: line)
        let c = e["central"]!
        near(est.central?.cupTdsPercent, c["cupTdsPercent"]!.doubleValue!, 1e-12)
        near(est.central?.servedYieldPercent, c["servedYieldPercent"]!.doubleValue!, 1e-12)
        near(est.central?.recoveredYieldPercent, c["recoveredYieldPercent"]!.doubleValue!, 1e-12)
        near(est.central?.groundsExtractionPercent, c["groundsExtractionPercent"]!.doubleValue!, 1e-12)
        for id in ["E", "M", "L"] { near(est.central?.concentrations[id], c["concentrations"]![id]!.doubleValue!, 1e-14) }
        let r = e["range"]!["cupTdsPercent"]!.arrayValue!
        near(est.cupTds?.lowerBound, r[0].doubleValue!, 1e-12)
        near(est.cupTds?.upperBound, r[1].doubleValue!, 1e-12)
        XCTAssertEqual(est.runs, 27)
        XCTAssertEqual(est.assumptions, e["assumptions"]!.arrayValue!.map { $0.stringValue! })
        near(est.ratioSlope, e["ratioSlope"]!.doubleValue!, 1e-15)
    }

    func testParityWithJS() throws {
        let fx = try fixture("model.json")
        let s = try fx["session"]!.decode(Session.self)
        check(ExtractionModel.estimate(session: s, cupInput: cupInput(from: s, cupId: s.cups[0].id)!), fx["expected"]!)
        let web = try fixture("web-export-sample.json")["payload"]!["sessions"]!.arrayValue![0].decode(Session.self)
        check(ExtractionModel.estimate(session: web, cupInput: cupInput(from: web, cupId: web.cups[0].id)!), fx["expectedWebSample"]!)
    }

    func single(_ water: Double, dose: Double, seconds: Double) -> ExtractionModel.Input {
        let t0 = 1e12
        return ExtractionModel.Input(doseGrams: dose, stages: [ExtractionModel.StageInput(id: "S", label: "S", waterGrams: water, pourEndAt: t0,
            valveOpenAt: t0 + seconds * 1000, flowStopAt: t0 + seconds * 1000, fractions: [(id: "S", collected: 10)])])
    }

    func testReducesToLiangEquilibrium() {
        let p = ExtractionModel.central
        let sim = ExtractionModel.simulate(single(225, dose: 15, seconds: 3 * 3600), p)
        near(sim.concentrations["S"], p.eEq / (15 + p.eEq), 1e-9)          // TDS = K·Emax / (R + K·Emax)
    }

    func testReducesToUniversalBrewingCurve() {
        let p = ExtractionModel.central
        for t in [0.0, 30, 120, 600] {
            let sim = ExtractionModel.simulate(single(100, dose: 20, seconds: t), p)
            let eq = p.eEq * 20
            let dis = p.rinse * eq + (eq - p.rinse * eq) * (1 - exp(-p.kPerMin * t / 60))
            near(sim.concentrations["S"], dis / (100 + dis), 1e-12)
        }
    }

    func testConservationAcrossGrid() throws {
        let s = try fixture("model.json")["session"]!.decode(Session.self)
        let inp = ExtractionModel.input(from: s).input!
        for p in ExtractionModel.grid {
            let sim = ExtractionModel.simulate(inp, p)
            XCTAssertTrue(sim.ok)
            near(sim.drainedSolids + sim.remainingExtractable, ExtractionModel.emax * s.dose.valueGrams, 1e-9)
        }
    }

    func testRefusesOpenStages() throws {
        var s = try fixture("model.json")["session"]!.decode(Session.self)
        s.stages[1].kind = "open"
        XCTAssertFalse(ExtractionModel.estimate(session: s, cupInput: cupInput(from: s, cupId: s.cups[0].id)!).ok)
    }
}
