#!/bin/bash

# Configuration
APP_DIR="/home/nepo/antigravity"
LOG_FILE="$APP_DIR/sastasabse.log"
PORT_BACKEND=3001
PORT_FRONTEND=5173

# Helper to check if a port is in use
check_port() {
    lsof -i :$1 > /dev/null 2>&1
    return $?
}

# Helper to get PIDs attached to a port
get_pids() {
    lsof -t -i :$1 2>/dev/null
}

start_app() {
    echo "Starting SastaSabse..."
    
    if check_port $PORT_BACKEND || check_port $PORT_FRONTEND; then
        echo "⚠️  It looks like SastaSabse is already running (ports are in use)."
        echo "Run './sastasabse.sh status' to check, or './sastasabse.sh stop' to kill existing instances."
        return 1
    fi

    cd "$APP_DIR" || exit
    
    # Start the app in the background using nohup
    # We pipe both stdout and stderr to the log file
    nohup npm run dev > "$LOG_FILE" 2>&1 &
    
    echo "✅ SastaSabse has been launched in the background!"
    echo "📄 Logs are being written to: $LOG_FILE"
    echo "⏳ Please wait 3-5 seconds for the servers to fully boot."
    echo ""
    echo "Use './sastasabse.sh status' to monitor."
}

stop_app() {
    echo "Stopping SastaSabse..."
    
    # Kill the concurrently parent process if it exists
    pkill -f "concurrently"
    
    # Find and kill the specific node and vite processes bound to our ports
    PIDS_FRONTEND=$(get_pids $PORT_FRONTEND)
    PIDS_BACKEND=$(get_pids $PORT_BACKEND)
    
    if [ -n "$PIDS_FRONTEND" ]; then
        kill -9 $PIDS_FRONTEND 2>/dev/null
        echo "Stopped Frontend (Vite) server."
    fi
    
    if [ -n "$PIDS_BACKEND" ]; then
        kill -9 $PIDS_BACKEND 2>/dev/null
        echo "Stopped Backend (Node) server."
    fi
    
    # Fallback cleanup for dangling node processes in the dev script
    pkill -f "node server/index.js" 2>/dev/null
    pkill -f "vite" 2>/dev/null
    
    echo "✅ SastaSabse has been stopped cleanly."
}

status_app() {
    echo "--- SastaSabse Status ---"
    
    if check_port $PORT_FRONTEND; then
        echo "🟢 Frontend App (Port $PORT_FRONTEND): RUNNING"
        echo "   Access it at: http://localhost:5173"
    else
        echo "🔴 Frontend App (Port $PORT_FRONTEND): STOPPED"
    fi
    
    if check_port $PORT_BACKEND; then
        echo "🟢 Backend API (Port $PORT_BACKEND): RUNNING"
    else
        echo "🔴 Backend API (Port $PORT_BACKEND): STOPPED"
    fi
    
    if check_port $PORT_FRONTEND && check_port $PORT_BACKEND; then
        echo ""
        echo "Status: ALL SYSTEMS ONLINE 🚀"
    fi
}

# CLI Argument Parsing
case "$1" in
    start)
        start_app
        ;;
    stop)
        stop_app
        ;;
    status)
        status_app
        ;;
    restart)
        stop_app
        sleep 2
        start_app
        ;;
    *)
        echo "Usage: $0 {start|stop|status|restart}"
        exit 1
        ;;
esac
