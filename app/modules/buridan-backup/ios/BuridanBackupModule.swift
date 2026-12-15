// BuridanBackup: a local Expo module with two functions, both on iOS only.
//
// `excludeFromBackup(path)` creates the directory if it is missing and sets
// NSURLIsExcludedFromBackupKey on it. Apple applies the flag to everything under a directory, so
// the SQLite files, including `-wal` and `-shm`, stay out of iCloud and device backups. The flag is
// lost when the directory is deleted and made again, so the app calls this on every boot before the
// database opens. `isExcludedFromBackup(path)` reads the flag back so the caller can fail closed.
//
// The database holds the couple key, which is why a backup copy is not acceptable. This file holds no
// secrets and logs nothing. Errors carry a fixed message and never the path or any value.

import ExpoModulesCore
import Foundation

internal final class BackupExclusionException: Exception {
  override var reason: String {
    "Could not set the backup exclusion"
  }
}

internal final class BackupReadException: Exception {
  override var reason: String {
    "Could not read the backup exclusion"
  }
}

public class BuridanBackupModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BuridanBackup")

    Function("excludeFromBackup") { (directoryPath: String) in
      var url = URL(fileURLWithPath: directoryPath, isDirectory: true)
      do {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
      } catch {
        throw BackupExclusionException()
      }
    }

    Function("isExcludedFromBackup") { (path: String) -> Bool in
      let url = URL(fileURLWithPath: path)
      do {
        let values = try url.resourceValues(forKeys: [.isExcludedFromBackupKey])
        return values.isExcludedFromBackup ?? false
      } catch {
        throw BackupReadException()
      }
    }
  }
}
