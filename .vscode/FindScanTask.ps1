
$scanArgs = [System.Collections.Generic.List[string]]::new()

if ($env:FINDSCAN_NAME) {
    $scanArgs.Add($env:FINDSCAN_NAME)
}

if ($env:FINDSCAN_DIR) {
    $scanArgs.Add("--dir")
    $scanArgs.Add($env:FINDSCAN_DIR)
}

if ($env:FINDSCAN_HASH) {
    $scanArgs.Add("--hash")
    $scanArgs.Add($env:FINDSCAN_HASH)
}

if ($env:FINDSCAN_NEAR) {
    $scanArgs.Add("--near")
    $scanArgs.Add($env:FINDSCAN_NEAR)
}

if ($env:FINDSCAN_MAPPINGS) {
    $scanArgs.Add("--mappings")
    $scanArgs.Add($env:FINDSCAN_MAPPINGS)
}

if ($env:FINDSCAN_MAX) {
    $scanArgs.Add("--max-tokens")
    $scanArgs.Add($env:FINDSCAN_MAX)
}

if ($env:FINDSCAN_JSON -eq "true") {
    $scanArgs.Add("--json")
}

$output = & node Scripts/FindScan.js @scanArgs 2>&1
$exitCode = $LASTEXITCODE

$output | ForEach-Object {
    Write-Host "$_"
}

$outputText = $output -join "`n"

$pattern = '(?ms)^//\s*[a-zA-Z0-9_-]{16,20}\s*\r?\n(?:(?:^[ \t]*//.*)\r?\n)*^[ \t]*\{.*?^[ \t]*\},?[ \t]*$'

if ($outputText -match $pattern) {
    $matches[0].Trim() | Set-Clipboard
    Write-Host "`nFindScan result copied to clipboard." -ForegroundColor Green
}
else {
    Write-Host "`nNo matching result block found; clipboard unchanged." -ForegroundColor Yellow
}

if ($exitCode -ne 0) {
    Write-Host "`nFindScan exited with code $exitCode." -ForegroundColor Red
}

exit $exitCode
