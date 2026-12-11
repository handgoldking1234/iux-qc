//go:build windows

// ScanQC PC 설치 파일: 안에 든 ScanQC_PC.zip 을 %LOCALAPPDATA%\Programs\ScanQC 에 풀고 바로가기를 만든 뒤 실행.
// 다시 실행하면 업데이트 (data 폴더의 설정·검수 기록은 그대로). "제거" 바로가기 = 같은 exe 를 /uninstall 로 실행.
package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

//go:embed payload.zip
var payload []byte

const appName = "ScanQC"
const version = "1.3.0"

var (
	user32      = syscall.NewLazyDLL("user32.dll")
	msgBox      = user32.NewProc("MessageBoxW")
)

const (
	mbOK          = 0x0
	mbOKCancel    = 0x1
	mbYesNo       = 0x4
	mbIconInfo    = 0x40
	mbIconWarn    = 0x30
	mbIconErr     = 0x10
	mbTopmost     = 0x40000
	idOK          = 1
	idYes         = 6
)

func box(text string, flags uintptr) int {
	t, _ := syscall.UTF16PtrFromString(text)
	c, _ := syscall.UTF16PtrFromString(appName + " 설치")
	r, _, _ := msgBox.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), flags|mbTopmost)
	return int(r)
}

func hidden(name string, args ...string) *exec.Cmd {
	c := exec.Command(name, args...)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	return c
}

func ps(script string) error {
	return hidden("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script).Run()
}

func psq(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func installDir() string {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base = filepath.Join(os.Getenv("USERPROFILE"), "AppData", "Local")
	}
	return filepath.Join(base, "Programs", appName)
}

func startMenu() string {
	return filepath.Join(os.Getenv("APPDATA"), "Microsoft", "Windows", "Start Menu", "Programs", appName)
}

func desktop() string {
	out, err := hidden("powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')").Output()
	if err == nil {
		if d := strings.TrimSpace(string(out)); d != "" {
			return d
		}
	}
	return filepath.Join(os.Getenv("USERPROFILE"), "Desktop")
}

// 켜져 있는 ScanQC 끄기 (스스로 끄기 요청 → 8507 포트를 잡은 프로세스 강제 종료)
func stopRunning() {
	cl := http.Client{Timeout: 3 * time.Second}
	if r, err := cl.Post("http://127.0.0.1:8507/api/shutdown", "application/json", strings.NewReader("{}")); err == nil {
		r.Body.Close()
		time.Sleep(1500 * time.Millisecond)
	}
	ps("Get-NetTCPConnection -LocalPort 8507 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object {$_ -gt 0} | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }")
	time.Sleep(500 * time.Millisecond)
}

func extract(dst string) error {
	zr, err := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		return err
	}
	for _, f := range zr.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		if i := strings.Index(name, "/"); i >= 0 && strings.EqualFold(name[:i], appName) {
			name = name[i+1:]
		}
		if name == "" || strings.Contains(name, "..") {
			continue
		}
		p := filepath.Join(dst, filepath.FromSlash(name))
		if f.FileInfo().IsDir() || strings.HasSuffix(name, "/") {
			os.MkdirAll(p, 0o755)
			continue
		}
		os.MkdirAll(filepath.Dir(p), 0o755)
		rc, err := f.Open()
		if err != nil {
			return err
		}
		var w *os.File
		for try := 0; try < 5; try++ { // 방금 끈 프로그램이 파일을 아직 잡고 있으면 잠깐 기다림
			if w, err = os.Create(p); err == nil {
				break
			}
			time.Sleep(700 * time.Millisecond)
		}
		if err != nil {
			rc.Close()
			return fmt.Errorf("%s: %v", name, err)
		}
		_, err = io.Copy(w, rc)
		rc.Close()
		w.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func shortcut(lnk, target, args, workdir, icon, desc string) error {
	return ps("$s=(New-Object -ComObject WScript.Shell).CreateShortcut(" + psq(lnk) + ");$s.TargetPath=" + psq(target) +
		";$s.Arguments=" + psq(args) + ";$s.WorkingDirectory=" + psq(workdir) + ";$s.IconLocation=" + psq(icon) +
		";$s.Description=" + psq(desc) + ";$s.Save()")
}

func wscript() string {
	w := os.Getenv("WINDIR")
	if w == "" {
		w = `C:\Windows`
	}
	return filepath.Join(w, "System32", "wscript.exe")
}

const uninstKey = `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\ScanQC`

func install() {
	dir := installDir()
	_, statErr := os.Stat(filepath.Join(dir, "server.py"))
	update := statErr == nil
	msg := "ScanQC " + version + " 을(를) 설치할까요?\n\n설치 위치: " + dir + "\n(관리자 권한 필요 없음)"
	if update {
		msg = "ScanQC 를 최신 버전(" + version + ")으로 업데이트할까요?\n\n설정과 검수 기록은 그대로 남아요.\n켜져 있는 ScanQC 는 잠깐 꺼졌다가 다시 켜져요."
	}
	if box(msg, mbOKCancel|mbIconInfo) != idOK {
		return
	}
	stopRunning()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		box("설치 폴더를 만들 수 없어요:\n"+err.Error(), mbOK|mbIconErr)
		return
	}
	if err := extract(dir); err != nil {
		box("파일을 풀지 못했어요:\n"+err.Error()+"\n\nScanQC 를 완전히 끈 뒤 다시 실행해 주세요.", mbOK|mbIconErr)
		return
	}
	// 이 설치 파일을 제거용으로 복사
	self, _ := os.Executable()
	uninst := filepath.Join(dir, "uninstall.exe")
	if b, err := os.ReadFile(self); err == nil && !strings.EqualFold(self, uninst) {
		os.WriteFile(uninst, b, 0o755)
	}
	ps("Get-ChildItem -LiteralPath " + psq(dir) + " -Recurse -Force | Unblock-File -ErrorAction SilentlyContinue")
	vbs, icon, ws := filepath.Join(dir, "ScanQC.vbs"), filepath.Join(dir, "static", "app.ico"), wscript()
	sm := startMenu()
	os.MkdirAll(sm, 0o755)
	shortcut(filepath.Join(sm, "ScanQC.lnk"), ws, `"`+vbs+`"`, dir, icon+",0", "ScanQC 스캔 이미지 검수")
	shortcut(filepath.Join(sm, "ScanQC 제거.lnk"), uninst, "/uninstall", dir, uninst+",0", "ScanQC 제거")
	shortcut(filepath.Join(desktop(), "ScanQC.lnk"), ws, `"`+vbs+`"`, dir, icon+",0", "ScanQC 스캔 이미지 검수")
	for _, a := range [][]string{
		{"DisplayName", "REG_SZ", "ScanQC"}, {"DisplayVersion", "REG_SZ", version}, {"Publisher", "REG_SZ", "IUX"},
		{"InstallLocation", "REG_SZ", dir}, {"DisplayIcon", "REG_SZ", icon}, {"UninstallString", "REG_SZ", `"` + uninst + `" /uninstall`},
		{"NoModify", "REG_DWORD", "1"}, {"NoRepair", "REG_DWORD", "1"},
	} {
		hidden("reg", "add", uninstKey, "/v", a[0], "/t", a[1], "/d", a[2], "/f").Run()
	}
	exec.Command(ws, vbs).Start()
	done := "설치가 끝났어요. ScanQC 를 실행할게요.\n\n다음부터는 바탕화면이나 시작 메뉴의 ScanQC 아이콘으로 여세요."
	if update {
		done = "업데이트가 끝났어요. ScanQC 를 다시 실행할게요."
	}
	box(done, mbOK|mbIconInfo)
}

func uninstall() {
	dir := installDir()
	if box("ScanQC 를 지울까요?\n\n프로그램 폴더(설정·검수 기록·백업 포함)를 모두 지워요:\n"+dir+"\n\n보정한 이미지 파일은 지우지 않아요.", mbYesNo|mbIconWarn) != idYes {
		return
	}
	stopRunning()
	os.RemoveAll(startMenu())
	os.Remove(filepath.Join(desktop(), "ScanQC.lnk"))
	hidden("reg", "delete", uninstKey, "/f").Run()
	// 지금 실행 중인 uninstall.exe 는 끝난 뒤에 지움
	for _, n := range []string{"python", "static", "문제해결", "data"} {
		os.RemoveAll(filepath.Join(dir, n))
	}
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if !strings.EqualFold(e.Name(), "uninstall.exe") {
			os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
	c := hidden("cmd", "/c", "ping 127.0.0.1 -n 3 >nul & rmdir /s /q \""+dir+"\"")
	c.Start()
	box("ScanQC 를 지웠어요.", mbOK|mbIconInfo)
}

func main() {
	for _, a := range os.Args[1:] {
		if strings.EqualFold(a, "/uninstall") || strings.EqualFold(a, "-uninstall") {
			uninstall()
			return
		}
	}
	install()
}
