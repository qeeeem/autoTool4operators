from pywinauto.application import Application
#打开目标应用程序
app = Application().start("path_to_application")
#定位目标窗口
app.window(title="Window Title").wait('exists', tirmeout=10)
window = app.window(title="Window Title")
#执行操作
window.button(title="Button Title").click()
window.edit(title="Edit Title").set_text("Text toinput")
window.combobox(title="Combobox Title").select("Opticon 1")
text = window.static_text(title="Text Title").window_text()
print(text)
# 关闭应用程序
app.kill()