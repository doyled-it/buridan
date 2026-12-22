Pod::Spec.new do |s|
  s.name           = 'BuridanBackup'
  s.version        = '0.0.0'
  s.summary        = 'Excludes a directory from iOS backups.'
  s.description    = 'Local Expo module for Buridan: sets and reads NSURLIsExcludedFromBackupKey.'
  s.license        = 'UNLICENSED'
  s.author         = 'Buridan'
  s.homepage       = 'https://github.com/doyled-it/buridan'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/doyled-it/buridan.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
