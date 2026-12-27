; Inno Setup script for {#AppName}. Build with installer\build.ps1 (needs Inno Setup 6).
; Per-user install: no administrator rights, nothing is written outside the user profile.

#define AppName "Armrest"
; The 0.x name: its shortcuts are removed on update. The AppId never changes.
#define OldAppName "Couch Jarvis"
; The exe and data folders before 0.5.0. An update stops and deletes the old exe; the app itself
; moves the data folders on its first start (pc-daemon/app_dirs.py).
#define OldExe "CouchJarvis.exe"
#define OldDataDir "CouchJarvis"
#define AppExe "Armrest.exe"

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{7B1E3C52-5A9D-4B5E-9C1A-2F4D8E6A0C31}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppName}
; New installs only: an update keeps the folder it finds (Programs\CouchJarvis before 0.5.0).
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=Armrest-Setup
Compression=lzma2/max
SolidCompression=yes
; The phone app's look: modern, following Windows' light / dark mode, no dividing lines, and the
; artwork build.ps1 draws (scripts/make_icons.py --windows: night canvas, soft glows, the app tile).
WizardStyle=modern dynamic windows11 hidebevels
WizardSizePercent=120
; the phone's page colours (web-remote/src/index.css --page-bg, light and dark)
WizardBackColor=#e9eee6
WizardBackColorDynamicDark=#0e1815
WizardSmallImageBackColor=#e9eee6
WizardSmallImageBackColorDynamicDark=#0e1815
WizardImageFile=brand\wizard-202.png,brand\wizard-336.png,brand\wizard-430.png
WizardImageFileDynamicDark=brand\wizard-202.png,brand\wizard-336.png,brand\wizard-430.png
WizardSmallImageFile=brand\small-58.png,brand\small-97.png,brand\small-124.png
WizardSmallImageFileDynamicDark=brand\small-58.png,brand\small-97.png,brand\small-124.png
SetupIconFile=brand\Armrest.ico
UninstallDisplayIcon={app}\{#AppExe}
; A first install opens on the welcome page (the artwork); an update skips it (ShouldSkipPage).
DisableWelcomePage=no
DisableReadyPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName={#AppName}
CloseApplications=force

[Messages]
WelcomeLabel1=Welcome to {#AppName}
WelcomeLabel2=Your PC, within arm's reach: any phone becomes the remote for the computer on your TV, by voice, buttons, a touchpad and a keyboard.%n%nNo accounts and no Wi-Fi setup. This takes about a minute.
SelectTasksDesc=A couple of choices before installing.
SelectTasksLabel2=
FinishedHeadingLabel=You're all set
FinishedLabelNoIcons={#AppName} is installed. Open it and a QR code appears on the TV: scan it with your phone's camera and you're paired.%n%n{#AppName} then waits in the tray by the clock. Click its icon to open it; right-click for play / pause, the QR code, or Quit.
FinishedLabel={#AppName} is installed. Open it and a QR code appears on the TV: scan it with your phone's camera and you're paired.%n%n{#AppName} then waits in the tray by the clock. Click its icon to open it; right-click for play / pause, the QR code, or Quit.
ClickFinish=
ButtonFinish=&Done
UninstalledAll={#AppName} was removed from your computer.

[InstallDelete]
; 0.x shortcuts used the old name; the new ones replace them (the app, its data and the AppId are unchanged)
Type: files; Name: "{autoprograms}\{#OldAppName}.lnk"
Type: files; Name: "{autoprograms}\{#OldAppName} settings.lnk"
Type: files; Name: "{autodesktop}\{#OldAppName}.lnk"
; the exe before 0.5.0
Type: files; Name: "{app}\{#OldExe}"
; the older version's libraries: one left behind can be loaded instead of the new one, and then nothing works.
; Only the program is in this folder; settings and paired phones are in the user's AppData.
Type: filesandordirs; Name: "{app}\_internal"

[Tasks]
Name: "startup"; Description: "Start {#AppName} when I sign in, so the phone always finds the TV"
Name: "desktopicon"; Description: "Add a desktop shortcut"; Flags: unchecked

[Files]
Source: "dist\Armrest\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\scripts\setup_brain.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autoprograms}\{#AppName} settings"; Filename: "{app}\{#AppExe}"; Parameters: "--open-settings"; Comment: "Open {#AppName}'s settings (AI keys, subtitles, which screen is the TV)"
Name: "{autoprograms}\Set up AI brain"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup_brain.ps1"" -Pause"; Comment: "Download the local AI model that understands free-form commands (about 2-8 GB)"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Registry]
; the startup entry before 0.5.0 pointed at the old exe
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "CouchJarvis"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "{#AppName}"; ValueData: """{app}\{#AppExe}"""; Flags: uninsdeletevalue; Tasks: startup; Check: WantsStartup
; the app's Settings can turn starting at sign-in on later: uninstalling removes it either way
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "{#AppName}"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\{#AppExe}"; Flags: nowait runasoriginaluser; Check: RelaunchAfterSilentUpdate
Filename: "{app}\{#AppExe}"; Description: "Open {#AppName} now (the pairing QR code appears on the TV)"; Flags: nowait postinstall skipifsilent
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup_brain.ps1"" -PauseOnError"; Description: "Download the offline AI for free-form commands (2-8 GB; not needed with a Gemini key)"; Flags: nowait postinstall skipifsilent; Check: OfferBrainDownload

[UninstallRun]
Filename: "taskkill.exe"; Parameters: "/im {#AppExe} /im {#OldExe} /f"; Flags: runhidden; RunOnceId: "StopArmrest"

[Code]
const
  { The AppId above, as Windows stores it. NEVER change it: it is how every later installer
    recognises an existing install and updates it in place (plan.md section 12). }
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{7B1E3C52-5A9D-4B5E-9C1A-2F4D8E6A0C31}_is1';

  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

var
  StartedAtSignIn, StartupShown: Boolean;
  KeyPage: TInputQueryWizardPage;
  PreviousVersion: String;  { empty on a first install }

function InstalledVersion: String;
begin
  Result := '';
  if not RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', Result) then
    if not RegQueryStringValue(HKLM, UninstallKey, 'DisplayVersion', Result) then
      Result := '';
end;

{ -1: A is older than B, 0: same (or unreadable), 1: A is newer }
function CompareVersions(const A, B: String): Integer;
var
  PackedA, PackedB: Int64;
begin
  if not (StrToVersion(A, PackedA) and StrToVersion(B, PackedB)) then
    Result := 0
  else
    Result := ComparePackedVersion(PackedA, PackedB);
end;

function Updating: Boolean;
begin
  Result := PreviousVersion <> '';
end;

function NoGeminiKey: Boolean;
begin
  Result := Trim(KeyPage.Values[0]) = '';
end;

{ Only a first install offers the local brain download; an update keeps what is already set up. }
function OfferBrainDownload: Boolean;
begin
  Result := (not Updating) and NoGeminiKey;
end;

function RelaunchAfterSilentUpdate: Boolean;
begin
  Result := Updating and WizardSilent;
end;

{ An update shows and keeps what the app's own Settings say now, not what was ticked at the first install. }
procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID <> wpSelectTasks) or StartupShown or (PreviousVersion = '') then Exit;
  StartupShown := True;
  if StartedAtSignIn then WizardSelectTasks('startup') else WizardSelectTasks('!startup');
end;

function WantsStartup: Boolean;
begin
  Result := StartupShown or (PreviousVersion = '') or StartedAtSignIn or (ExpandConstant('{param:TASKS|}') <> '');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  { an update keeps the settings (and any key) as they are, and needs no welcome }
  Result := Updating and ((PageID = KeyPage.ID) or (PageID = wpWelcome));
end;

procedure InitializeWizard;
begin
  KeyPage := CreateInputQueryPage(wpSelectTasks, 'Say anything (optional)',
    'Buttons, the touchpad and common phrases work without this.',
    'For free-form requests ("put on something relaxing"), paste a free Gemini key from ' +
    'aistudio.google.com/apikey. Fast, and no big download.' + #13#10#13#10 +
    'Or leave it empty and download the offline AI after installing. You can change this any ' +
    'time in Start menu > {#AppName} settings.');
  KeyPage.Add('Gemini key:', False);
end;

{ The settings folder the app uses: the CouchJarvis one until the app has moved it (app_dirs.py). }
function DataDir: String;
begin
  Result := ExpandConstant('{userappdata}\{#OldDataDir}');
  if (not DirExists(Result)) or FileExists(Result + '\MOVED_TO_ARMREST.txt') then
    Result := ExpandConstant('{userappdata}\{#AppName}');
end;

{ A key line under either name: CJ_ before 0.5.0, ARMREST_ since. }
function IsKeyLine(const Line: String): Boolean;
begin
  Result := (Pos('ARMREST_GEMINI_API_KEY=', Trim(Line)) = 1) or (Pos('CJ_GEMINI_API_KEY=', Trim(Line)) = 1);
end;

procedure SaveGeminiKey;
var
  Config, Key: String;
  Lines, Kept: TArrayOfString;
  I, N: Integer;
begin
  Key := Trim(KeyPage.Values[0]);
  if Key = '' then Exit;
  Config := DataDir + '\config.env';
  ForceDirectories(DataDir);
  { keep the user's settings, else start from the shipped defaults (relay and phone-app addresses) }
  if not LoadStringsFromFile(Config, Lines) then
    if not LoadStringsFromFile(ExpandConstant('{app}\_internal\installer\defaults.env'), Lines) then
      SetArrayLength(Lines, 0);
  { whole lines only, and any earlier key is replaced (a reinstall must not add a second one) }
  SetArrayLength(Kept, GetArrayLength(Lines) + 1);
  N := 0;
  for I := 0 to GetArrayLength(Lines) - 1 do
    if not IsKeyLine(Lines[I]) then
    begin
      Kept[N] := Lines[I];
      N := N + 1;
    end;
  Kept[N] := 'ARMREST_GEMINI_API_KEY=' + Key;
  SetArrayLength(Kept, N + 1);
  SaveStringsToUTF8FileWithoutBOM(Config, Kept, False);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep <> ssPostInstall then Exit;
  SaveGeminiKey;
  { un-ticked in an update: [Registry] only ever adds the entry }
  if StartupShown and not WizardIsTaskSelected('startup') then
  begin
    RegDeleteValue(HKCU, RunKey, '{#AppName}');
    RegDeleteValue(HKCU, RunKey, '{#OldDataDir}');
  end;
end;

function EdgeInstalled: Boolean;
begin
  Result := RegKeyExists(HKLM, 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe')
         or RegKeyExists(HKCU, 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe');
end;

function ExeRunning(const Exe: String): Boolean;
var
  Code: Integer;
begin
  Result := Exec(ExpandConstant('{cmd}'),
    '/c tasklist /fi "imagename eq ' + Exe + '" /nh | find /i "' + Exe + '" >nul',
    '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ A supervisor can start a fresh copy between one kill and the next, so kill until none is left.
  Both names: an update from before 0.5.0 finds the old exe running.
  Never the whole tree (taskkill's t switch): a browser the app opened a page in is its child, with
  the user's tabs, and so is a Setup started from that browser's downloads. }
procedure StopApp;
var
  Code, Tries: Integer;
begin
  for Tries := 1 to 10 do
  begin
    Exec('taskkill.exe', '/im {#AppExe} /im {#OldExe} /f', '', SW_HIDE, ewWaitUntilTerminated, Code);
    Sleep(1000);
    if not (ExeRunning('{#AppExe}') or ExeRunning('{#OldExe}')) then Break;
  end;
  Sleep(500);  { let Windows release the files }
end;

procedure PowerShell(const Command: String);
var
  Code: Integer;
begin
  Exec('powershell.exe', '-NoProfile -NonInteractive -Command "' + Command + '"', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

{ What the app started from its own folder (the browser driver) goes with it, by its place on the disk. }
procedure StopHelpers;
var
  Dir: String;
begin
  Dir := ExpandConstant('{app}\_internal\');
  StringChangeEx(Dir, '''', '''''', True);
  PowerShell('Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith(''' + Dir +
    ''', ''OrdinalIgnoreCase'') } | Stop-Process -Force -ErrorAction SilentlyContinue');
end;

{ Runs right before Setup checks for files in use. The app is a background process with no window
  Windows could ask to close, so that check would give up. Not any earlier: whoever cancels Setup
  before it installs keeps a running app. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if PreviousVersion <> '' then
  begin
    StopApp;
    StopHelpers;
  end;
end;

function InitializeSetup: Boolean;
var
  Order: Integer;
begin
  Result := True;
  PreviousVersion := InstalledVersion;
  StartedAtSignIn := RegValueExists(HKCU, RunKey, '{#AppName}') or RegValueExists(HKCU, RunKey, '{#OldDataDir}');
  if PreviousVersion <> '' then
  begin
    Order := CompareVersions(PreviousVersion, '{#AppVersion}');
    if Order > 0 then
      Result := SuppressibleMsgBox('{#AppName} ' + PreviousVersion + ' is already installed, which is newer ' +
                  'than this installer ({#AppVersion}). Install the older version over it?',
                  mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES
    else if Order = 0 then
      Result := SuppressibleMsgBox('{#AppName} ' + PreviousVersion + ' is already installed. Reinstall it?',
                  mbConfirmation, MB_YESNO, IDYES) = IDYES
    else
      Result := SuppressibleMsgBox('{#AppName} (formerly {#OldAppName}) ' + PreviousVersion +
                  ' is installed. This will update it to {#AppVersion}.' + #13#10#13#10 +
                  'Your settings and paired phones are kept. {#AppName} ' +
                  'is closed for a moment and started again afterwards.',
                  mbInformation, MB_OKCANCEL, IDOK) = IDOK;
  end
  else if not EdgeInstalled then
    Result := SuppressibleMsgBox('Microsoft Edge was not found. {#AppName} drives Edge to play your media, so ' +
                     'install Edge first.' + #13#10#13#10 + 'Install {#AppName} anyway?',
                     mbConfirmation, MB_YESNO, IDYES) = IDYES;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    StopApp;
    StopHelpers;
  end;
  if CurUninstallStep = usPostUninstall then
    { suppressible, so a silent uninstall never waits for a click; the silent answer keeps the data }
    if SuppressibleMsgBox('Also delete your {#AppName} settings, paired phones and the TV browser profile?',
              mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
    begin
      { the TV's browser holds its profile open: close that one, never the user's own }
      PowerShell('Get-CimInstance Win32_Process | Where-Object { $_.Name -eq ''msedge.exe'' -and $_.CommandLine -like ''*\{#AppName}\edge-profile*'' } | ' +
        'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }');
      Sleep(500);
      DelTree(ExpandConstant('{userappdata}\{#AppName}'), True, True, True);
      DelTree(ExpandConstant('{localappdata}\{#AppName}'), True, True, True);
      { not moved yet (or only the note left behind by the move) }
      DelTree(ExpandConstant('{userappdata}\{#OldDataDir}'), True, True, True);
      DelTree(ExpandConstant('{localappdata}\{#OldDataDir}'), True, True, True);
    end;
end;
