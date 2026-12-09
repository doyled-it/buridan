import XCTest

final class ShareFlowUITests: XCTestCase {
  func shot(_ name: String) {
    let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    a.name = name; a.lifetime = .keepAlways; add(a)
  }

  func testShareFromSafariWritesInboxAndProbe() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "com.doyled-it.buridan.smoke")
    app.launch()
    XCTAssertTrue(app.staticTexts["Buridan smoke build"].waitForExistence(timeout: 20))
    if app.buttons["Reset results"].waitForExistence(timeout: 5) { app.buttons["Reset results"].tap() }
    // Dismiss a notification permission alert if it shows.
    sleep(2); shot("1-app-after-reset")

    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.launch()
    sleep(3)
    sleep(3); shot("3-safari-loaded")
    if safari.buttons["Close"].waitForExistence(timeout: 3) { safari.buttons["Close"].tap() }
    let more = safari.buttons["MoreMenuButton"]
    XCTAssertTrue(more.waitForExistence(timeout: 10), "more button")
    more.tap()
    sleep(1); shot("3b-more-menu")
    let share = safari.buttons["Share"].exists ? safari.buttons["Share"] : safari.cells["Share"]
    XCTAssertTrue(share.waitForExistence(timeout: 10), "share item")
    share.tap()
    sleep(2); shot("4-share-sheet")
    let ours = safari.collectionViews.cells["Buridan Smoke"].exists ? safari.collectionViews.cells["Buridan Smoke"] : safari.staticTexts["Buridan Smoke"]
    if !ours.waitForExistence(timeout: 5) {
      // Try More.
      if safari.cells["More"].exists { safari.cells["More"].tap() } else if safari.buttons["More"].exists { safari.buttons["More"].tap() }
      sleep(2); shot("4b-more")
    }
    XCTAssertTrue(ours.waitForExistence(timeout: 10), "extension listed in share sheet")
    ours.tap()
    sleep(3); shot("5-compose-sheet")
    let save = safari.buttons["Save"].exists ? safari.buttons["Save"] : safari.buttons["Post"]
    XCTAssertTrue(save.waitForExistence(timeout: 10), "Save/Post button")
    shot("5b-button-title-\(save.label)")
    save.tap()
    sleep(3); shot("6-after-save")
    XCTAssertTrue(safari.state == .runningForeground, "source app stays in front")

    app.activate()
    XCTAssertTrue(app.staticTexts["Buridan smoke build"].waitForExistence(timeout: 20))
    sleep(4); shot("7-app-after-import")
    var texts: [String] = []
    for t in app.staticTexts.allElementsBoundByIndex { texts.append(t.label) }
    print("APPTEXTS:", texts.joined(separator: " | "))
    try? texts.joined(separator: "\n").write(toFile: "/tmp/buridan-smoke-sim/apptexts.txt", atomically: true, encoding: .utf8)
  }

  func testPushArrivesWhileOpen() throws {
    let monitor = addUIInterruptionMonitor(withDescription: "notif") { alert in
      for label in ["Allow", "OK"] { if alert.buttons[label].exists { alert.buttons[label].tap(); return true } }
      return false
    }
    _ = monitor
    let app = XCUIApplication(bundleIdentifier: "com.doyled-it.buridan.smoke")
    app.launch()
    XCTAssertTrue(app.staticTexts["Buridan smoke build"].waitForExistence(timeout: 20))
    if app.buttons["Reset results"].waitForExistence(timeout: 5) { app.buttons["Reset results"].tap() }
    app.tap()
    // Signal readiness, then wait for the shell to run simctl push.
    try? "ready".write(toFile: "/tmp/buridan-smoke-sim/ready.txt", atomically: true, encoding: .utf8)
    var got = false
    for _ in 0..<60 {
      app.tap()
      if app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Your move in Buridan'")).count > 0 { got = true; break }
      sleep(1)
    }
    shot("push-after")
    var texts: [String] = []
    for t in app.staticTexts.allElementsBoundByIndex { texts.append(t.label) }
    try? texts.joined(separator: "\n").write(toFile: "/tmp/buridan-smoke-sim/pushtexts.txt", atomically: true, encoding: .utf8)
    XCTAssertTrue(got, "push text visible in app")
  }
}
