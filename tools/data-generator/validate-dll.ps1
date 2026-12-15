<#
  Loads Shinra Meter's own Tera.Core.dll (read only, in this PowerShell process; Shinra itself is not started)
  and runs its data loaders on a data folder, to prove the files parse exactly as the meter parses them.

  Usage:
    pwsh -NoProfile -File validate-dll.ps1 [-DataDir <resources\data to check>] [-OrigDataDir <original resources\data>] [-ShinraDir <folder with Tera.Core.dll>]
  -ShinraDir defaults to this repo (the mod folder) and -DataDir to its resources\data.

  Prints counts for every loader plus spot checks (JSON). Exit code 1 if a loader throws.
#>
param(
  [string]$ShinraDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')),
  [string]$DataDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\resources\data')),
  [string]$OrigDataDir = '',
  [string]$Lang = 'EU-EN'
)
$ErrorActionPreference = 'Stop'

$dll = Join-Path $ShinraDir 'Tera.Core.dll'
[System.AppDomain]::CurrentDomain.add_AssemblyResolve({
  param($s, $e)
  $p = Join-Path $ShinraDir (([System.Reflection.AssemblyName]$e.Name).Name + '.dll')
  if (Test-Path $p) { return [System.Reflection.Assembly]::LoadFrom($p) } else { return $null }
}.GetNewClosure())
$asm = [System.Reflection.Assembly]::LoadFrom($dll)
function T([string]$n) { $asm.GetType($n, $true) }
$flags = [System.Reflection.BindingFlags]'NonPublic,Public,Instance'
function Field($o, [string]$n) { $o.GetType().GetField($n, $flags).GetValue($o) }
function New-Obj([string]$type, [object[]]$a) { [System.Activator]::CreateInstance((T $type), $a) }

function Test-Data([string]$dir) {
  $r = [ordered]@{ dataDir = $dir }
  try {
    # --- monsters (+ monsters-override.xml) ---
    $npc = New-Obj 'Tera.Game.NpcDatabase' @($dir, $Lang, $false)
    $dict = Field $npc '_dictionary'
    $r.npc = [ordered]@{ entries = $dict.Count; zones = (Field $npc '_zoneNames').Count }
    $show = { param($z, $t) $i = $npc.GetOrNull([uint16]$z, [uint32]$t); if ($i) { "$($i.Name) | boss=$($i.Boss) | hp=$($i.HP) | area=$($i.Area)" } else { '(not in data)' } }
    $r.npc.samples = [ordered]@{
      'Aurah 358,1002'               = & $show 358 1002
      'Nightmare Lumikan 3204,1000'  = & $show 3204 1000
      'override 950,3017'            = & $show 950 3017
      'override 808,20081000'        = & $show 808 20081000
      'override 916,1001'            = & $show 916 1001
      'override 713,81301'           = & $show 713 81301
      'added 427,2002'               = & $show 427 2002
      'added zone 804,1000'          = & $show 804 1000
      'renamed 249,1002'             = & $show 249 1002
      'zone 1023,20170711'           = & $show 1023 20170711
      'boss 112,1000'                = & $show 112 1000
    }
    # every entry of monsters-override.xml must win over the main file
    $ov = [xml](Get-Content -Raw -Encoding utf8 (Join-Path $dir 'monsters\monsters-override.xml'))
    $okCount = 0; $bad = @()
    foreach ($z in $ov.Zones.Zone) { foreach ($m in $z.Monster) {
      $i = $npc.GetOrNull([uint16]$z.GetAttribute('id'), [uint32]$m.GetAttribute('id'))
      $ok = $i -ne $null
      if ($ok -and $m.HasAttribute('isBoss')) { $ok = $ok -and ($i.Boss -eq [bool]::Parse($m.GetAttribute('isBoss'))) }
      if ($ok -and $m.HasAttribute('hp')) { $ok = $ok -and ($i.HP -eq [int64]$m.GetAttribute('hp')) }
      if ($ok -and $m.HasAttribute('name')) { $ok = $ok -and ($i.Name -eq $m.GetAttribute('name')) }
      if ($ok) { $okCount++ } else { $bad += "$($z.GetAttribute('id')),$($m.GetAttribute('id'))" }
    } }
    $r.npc.overrideEntriesApplied = "$okCount ok, $($bad.Count) not applied $($bad -join ' ')"

    # --- pets (uses the monster database) ---
    $pets = New-Obj 'Tera.Game.PetSkillDatabase' @($dir, $Lang, $npc)
    $r.petSkills = (Field $pets '_petSkilldata').Count

    # --- abnormalities ---
    $hd = New-Obj 'Tera.Game.HotDotDatabase' @($dir, $Lang)
    $all = Field $hd '_hotdots'
    $r.hotdot = [ordered]@{ entries = $all.Count }
    $h = { param($id) if ($all.ContainsKey([int]$id)) { $x = $all[[int]$id]; "$($x.Name) | time=$($x.Time) | tick=$($x.Tick) | hp=$($x.Hp) | mp=$($x.Mp) | abType=$($x.AbType) | isBuff=$($x.IsBuff) | isShow=$($x.IsShow) | effects=$($x.Effects.Count) | item=$($x.ItemName)" } else { '(not in data: meter would show Unknown DOT)' } }
    $r.hotdot.samples = [ordered]@{
      '52'       = & $h 52
      '70243'    = & $h 70243
      '70244'    = & $h 70244
      '1510'     = & $h 1510
      '701500'   = & $h 701500
      '781011'   = & $h 781011
      '781092'   = & $h 781092
      '429017'   = & $h 429017
      '5020004'  = & $h 5020004
      '8000079'  = & $h 8000079
      '701700'   = & $h 701700
    }

    # --- player skills ---
    $sk = New-Obj 'Tera.Game.SkillDatabase' @($dir, $Lang)
    $ud = Field $sk '_userSkilldata'
    $n = 0; foreach ($v in $ud.Values) { $n += $v.Count }
    $rgcT = T 'Tera.Game.RaceGenderClass'
    $common = [System.Activator]::CreateInstance($rgcT, @('Common', 'Common', 'Common'))
    $sname = { param($id) $s = $sk.GetOrNull($common, [int]$id); if ($s) { $s.Name } else { '(not in data)' } }
    $r.skills = [ordered]@{ groups = $ud.Count; skills = $n; samples = [ordered]@{
      '98140000' = & $sname 98140000; '98141000' = & $sname 98141000; '1003262' = & $sname 1003262; '14600263' = & $sname 14600263; '14600483' = & $sname 14600483 } }

    # --- map names (Discord rich presence) ---
    $map = New-Obj 'Tera.Game.MapData' @($dir, $Lang)
    $sections = 0; foreach ($w in $map.Worlds.Values) { foreach ($g in $w.Guards.Values) { $sections += $g.Sections.Count } }
    $loc = { param($w, $g, $s) $l = New-Obj 'Tera.Game.Location' @([uint32]$w, [uint32]$g, [uint32]$s, [double]0, [double]0); $map.GetFullName($l) }
    $r.map = [ordered]@{ worlds = $map.Worlds.Count; sections = $sections; names = $map.Names.Count; samples = [ordered]@{
      '1/7/74'     = & $loc 1 7 74
      '2/27/3153'  = & $loc 2 27 3153
      '9999/1/9950'= & $loc 9999 1 9950
      '9999/27/9034' = & $loc 9999 27 9034
      '1/1/1'      = & $loc 1 1 1 } }

    # --- servers ---
    $srv = New-Obj 'Tera.Game.ServerDatabase' @($dir)
    $langT = T 'Tera.Game.Messages.LangEnum'
    $srv.Language = [System.Enum]::Parse($langT, 'EU_EN')
    $s2800 = $srv.GetServer(2800, $null)
    $r.servers = [ordered]@{ byIp = $srv.GetServersByIp().Count; name2800 = $srv.GetServerName(2800, $null); server2800 = if ($s2800) { "$($s2800.Name) | $($s2800.Region)" } else { '(none)' } }
    $r.ok = $true
  } catch {
    $r.ok = $false
    $r.error = ($_.Exception.GetBaseException().GetType().FullName + ': ' + $_.Exception.GetBaseException().Message)
  }
  return $r
}

$out = [ordered]@{ teraCore = $asm.FullName; new = (Test-Data $DataDir) }
if ($OrigDataDir) { $out.original = Test-Data $OrigDataDir }
$out | ConvertTo-Json -Depth 6
if (-not $out.new.ok) { exit 1 }
