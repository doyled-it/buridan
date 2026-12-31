# Adds a throwaway UI test target to the GENERATED (never committed) Xcode project.
# usage: ruby add_ui_test_target.rb <path to .xcodeproj> <swift test file>
require 'xcodeproj'

proj_path, src = ARGV
proj = Xcodeproj::Project.open(proj_path)
app = proj.targets.find { |t| t.name == 'BuridanSmoke' }
t = proj.new_target(:ui_test_bundle, 'SmokeUITests', :ios, '18.0')
t.add_dependency(app)
t.add_file_references([proj.main_group.new_file(src)])
t.build_configurations.each do |c|
  s = c.build_settings
  s['TEST_TARGET_NAME'] = 'BuridanSmoke'
  s['PRODUCT_NAME'] = '$(TARGET_NAME)'
  s['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.example.SmokeUITests'
  s['GENERATE_INFOPLIST_FILE'] = 'YES'
  s['SWIFT_VERSION'] = '5.0'
  s['CODE_SIGN_STYLE'] = 'Manual'
  s['CODE_SIGN_IDENTITY'] = '-'
  s['DEVELOPMENT_TEAM'] = ''
end
proj.save
scheme_path = Xcodeproj::XCScheme.shared_data_dir(proj_path) + 'BuridanSmoke.xcscheme'
scheme = Xcodeproj::XCScheme.new(scheme_path)
scheme.test_action.add_testable(Xcodeproj::XCScheme::TestAction::TestableReference.new(t))
scheme.save!
puts 'UI test target added'
